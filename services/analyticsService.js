import neo4j from 'neo4j-driver';
import { readQuery, writeQuery } from '../config/neo4j.js';

const SENSITIVE_KEY_RE = /pass(word)?|token|otp|secret|auth|cookie|credential|cvv|card/i;

function sanitizeMetadata(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return {};
  }
  const clean = {};
  for (const [key, val] of Object.entries(metadata)) {
    if (SENSITIVE_KEY_RE.test(key)) continue;
    if (val === undefined) continue;
    if (typeof val === 'string' && val.length > 500) {
      clean[key] = val.slice(0, 500);
    } else if (typeof val === 'object' && val !== null) {
      clean[key] = sanitizeMetadata(val);
    } else {
      clean[key] = val;
    }
  }
  return clean;
}

function toNum(val, fallback = 0) {
  if (val === null || val === undefined) return fallback;
  const n = typeof val === 'object' && typeof val.toNumber === 'function' ? val.toNumber() : Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export const AnalyticsService = {
  /**
   * Start or resume a session for a visitor (and link authenticated user if present)
   */
  async startSession({ visitorId, sessionId, userId = null, entryPage = '/', userAgentFamily = 'unknown' }) {
    const now = new Date().toISOString();
    const cypher = `
      MERGE (v:Visitor { visitorId: $visitorId })
      ON CREATE SET
        v.firstVisitAt = $now,
        v.lastVisitAt = $now,
        v.totalSessions = 0,
        v.isReturning = false,
        v.userAgentFamily = $userAgentFamily
      ON MATCH SET
        v.lastVisitAt = $now,
        v.isReturning = CASE WHEN coalesce(v.totalSessions, 0) >= 1 THEN true ELSE false END,
        v.userAgentFamily = coalesce(v.userAgentFamily, $userAgentFamily)

      MERGE (s:Session { sessionId: $sessionId })
      ON CREATE SET
        s.visitorId = $visitorId,
        s.userId = $userId,
        s.startedAt = $now,
        s.lastActivityAt = $now,
        s.endedAt = null,
        s.entryPage = $entryPage,
        s.exitPage = $entryPage,
        s.totalPageViews = 0,
        s.durationMs = 0,
        s.activeTimeMs = 0,
        s.idleTimeMs = 0,
        s.status = 'active',
        v.totalSessions = coalesce(v.totalSessions, 0) + 1
      ON MATCH SET
        s.lastActivityAt = $now,
        s.userId = coalesce(s.userId, $userId)

      MERGE (v)-[:STARTED]->(s)

      WITH v, s
      FOREACH (_ IN CASE WHEN $userId IS NOT NULL THEN [1] ELSE [] END |
        MERGE (u:User { id: $userId })
        MERGE (u)-[:PARTICIPATED_IN]->(s)
        MERGE (v)-[:IDENTIFIED_AS]->(u)
      )

      RETURN s.sessionId AS sessionId, v.isReturning AS isReturning
    `;
    const records = await writeQuery(cypher, {
      visitorId,
      sessionId,
      userId,
      entryPage,
      userAgentFamily,
      now,
    });
    return {
      sessionId: records?.[0]?.get('sessionId') || sessionId,
      isReturning: Boolean(records?.[0]?.get('isReturning')),
    };
  },

  /**
   * Update session & current page view durations via periodic heartbeat
   */
  async heartbeat({
    sessionId,
    visitorId,
    userId = null,
    pageViewId = null,
    durationMs = 0,
    activeTimeMs = 0,
    idleTimeMs = 0,
    pageDurationMs = 0,
    pageActiveTimeMs = 0,
    pageIdleTimeMs = 0,
  }) {
    const now = new Date().toISOString();
    const cypher = `
      MATCH (s:Session { sessionId: $sessionId })
      SET s.lastActivityAt = $now,
          s.durationMs = CASE WHEN $durationMs > coalesce(s.durationMs, 0) THEN $durationMs ELSE s.durationMs END,
          s.activeTimeMs = CASE WHEN $activeTimeMs > coalesce(s.activeTimeMs, 0) THEN $activeTimeMs ELSE s.activeTimeMs END,
          s.idleTimeMs = CASE WHEN $idleTimeMs > coalesce(s.idleTimeMs, 0) THEN $idleTimeMs ELSE s.idleTimeMs END,
          s.userId = coalesce(s.userId, $userId),
          s.status = CASE WHEN s.status = 'ended' THEN 'ended' ELSE 'active' END

      WITH s
      OPTIONAL MATCH (v:Visitor { visitorId: $visitorId })
      SET v.lastVisitAt = $now

      WITH s
      FOREACH (_ IN CASE WHEN $userId IS NOT NULL THEN [1] ELSE [] END |
        MERGE (u:User { id: $userId })
        MERGE (u)-[:PARTICIPATED_IN]->(s)
      )

      WITH s
      OPTIONAL MATCH (pv:PageView { pageViewId: $pageViewId })
      FOREACH (_ IN CASE WHEN pv IS NOT NULL THEN [1] ELSE [] END |
        SET pv.exitedAt = $now,
            pv.durationMs = CASE WHEN $pageDurationMs > coalesce(pv.durationMs, 0) THEN $pageDurationMs ELSE pv.durationMs END,
            pv.activeTimeMs = CASE WHEN $pageActiveTimeMs > coalesce(pv.activeTimeMs, 0) THEN $pageActiveTimeMs ELSE pv.activeTimeMs END,
            pv.idleTimeMs = CASE WHEN $pageIdleTimeMs > coalesce(pv.idleTimeMs, 0) THEN $pageIdleTimeMs ELSE pv.idleTimeMs END
      )
    `;
    await writeQuery(cypher, {
      sessionId,
      visitorId,
      userId,
      pageViewId,
      durationMs: Math.max(0, Math.round(durationMs)),
      activeTimeMs: Math.max(0, Math.round(activeTimeMs)),
      idleTimeMs: Math.max(0, Math.round(idleTimeMs)),
      pageDurationMs: Math.max(0, Math.round(pageDurationMs)),
      pageActiveTimeMs: Math.max(0, Math.round(pageActiveTimeMs)),
      pageIdleTimeMs: Math.max(0, Math.round(pageIdleTimeMs)),
      now,
    });
  },

  /**
   * Mark a session as ended
   */
  async endSession({ sessionId, exitPage = null, durationMs = 0, activeTimeMs = 0, idleTimeMs = 0 }) {
    const now = new Date().toISOString();
    const cypher = `
      MATCH (s:Session { sessionId: $sessionId })
      SET s.status = 'ended',
          s.endedAt = $now,
          s.lastActivityAt = $now,
          s.exitPage = coalesce($exitPage, s.exitPage),
          s.durationMs = CASE WHEN $durationMs > coalesce(s.durationMs, 0) THEN $durationMs ELSE s.durationMs END,
          s.activeTimeMs = CASE WHEN $activeTimeMs > coalesce(s.activeTimeMs, 0) THEN $activeTimeMs ELSE s.activeTimeMs END,
          s.idleTimeMs = CASE WHEN $idleTimeMs > coalesce(s.idleTimeMs, 0) THEN $idleTimeMs ELSE s.idleTimeMs END
    `;
    await writeQuery(cypher, {
      sessionId,
      exitPage,
      durationMs: Math.max(0, Math.round(durationMs)),
      activeTimeMs: Math.max(0, Math.round(activeTimeMs)),
      idleTimeMs: Math.max(0, Math.round(idleTimeMs)),
      now,
    });
  },

  /**
   * Record a deduplicated PageView node and link [:HAS_PAGE_VIEW], [:OF_PAGE], and [:NEXT]
   */
  async trackPageView({ visitorId, sessionId, userId = null, pageViewId, prevPageViewId = null, path, title = '', userAgentFamily = 'unknown' }) {
    const now = new Date().toISOString();
    const cypher = `
      MERGE (p:Page { path: $path })
      ON CREATE SET p.title = $title
      ON MATCH SET p.title = CASE WHEN $title <> '' THEN $title ELSE p.title END

      MERGE (v:Visitor { visitorId: $visitorId })
      ON CREATE SET
        v.firstVisitAt = $now,
        v.lastVisitAt = $now,
        v.totalSessions = 0,
        v.isReturning = false,
        v.userAgentFamily = $userAgentFamily
      ON MATCH SET
        v.lastVisitAt = $now,
        v.userAgentFamily = CASE
          WHEN $userAgentFamily <> 'unknown' THEN $userAgentFamily
          ELSE coalesce(v.userAgentFamily, 'unknown')
        END

      MERGE (s:Session { sessionId: $sessionId })
      ON CREATE SET
        s.visitorId = $visitorId,
        s.userId = $userId,
        s.startedAt = $now,
        s.lastActivityAt = $now,
        s.endedAt = null,
        s.entryPage = $path,
        s.exitPage = $path,
        s.totalPageViews = 0,
        s.uniquePagesCount = 0,
        s.durationMs = 0,
        s.activeTimeMs = 0,
        s.idleTimeMs = 0,
        s.status = 'active',
        v.totalSessions = coalesce(v.totalSessions, 0) + 1
      ON MATCH SET
        s.userId = coalesce(s.userId, $userId)

      MERGE (v)-[:STARTED]->(s)

      WITH p, v, s
      FOREACH (_ IN CASE WHEN $userId IS NOT NULL THEN [1] ELSE [] END |
        MERGE (u:User { id: $userId })
        MERGE (u)-[:PARTICIPATED_IN]->(s)
        MERGE (v)-[:IDENTIFIED_AS]->(u)
      )

      WITH p, s
      MERGE (pv:PageView { sessionId: $sessionId, path: $path })
      ON CREATE SET
        pv.pageViewId = $pageViewId,
        pv.visitorId = $visitorId,
        pv.userId = $userId,
        pv.title = $title,
        pv.enteredAt = $now,
        pv.exitedAt = $now,
        pv.durationMs = 0,
        pv.activeTimeMs = 0,
        pv.idleTimeMs = 0,
        pv.viewCount = 1,
        pv.sequence = coalesce(s.uniquePagesCount, 0) + 1,
        s.uniquePagesCount = coalesce(s.uniquePagesCount, 0) + 1,
        s.totalPageViews = coalesce(s.totalPageViews, 0) + 1,
        s.exitPage = $path,
        s.lastActivityAt = $now
      ON MATCH SET
        pv.viewCount = coalesce(pv.viewCount, 1) + 1,
        pv.exitedAt = $now,
        pv.userId = coalesce(pv.userId, $userId),
        s.totalPageViews = coalesce(s.totalPageViews, 0) + 1,
        s.exitPage = $path,
        s.lastActivityAt = $now

      MERGE (s)-[:HAS_PAGE_VIEW]->(pv)
      MERGE (pv)-[:OF_PAGE]->(p)

      WITH pv
      OPTIONAL MATCH (prev:PageView { pageViewId: $prevPageViewId })
      FOREACH (_ IN CASE WHEN prev IS NOT NULL AND prev.pageViewId <> pv.pageViewId THEN [1] ELSE [] END |
        MERGE (prev)-[:NEXT]->(pv)
      )
    `;
    await writeQuery(cypher, {
      visitorId,
      sessionId,
      userId,
      pageViewId,
      prevPageViewId,
      path,
      title,
      userAgentFamily,
      now,
    });
  },

  /**
   * Record a deduplicated Event node
   */
  async trackEvent({ eventId, name, visitorId, sessionId, userId = null, pagePath = '/', metadata = {} }) {
    const now = new Date().toISOString();
    const cleanMeta = JSON.stringify(sanitizeMetadata(metadata));
    const cypher = `
      MERGE (v:Visitor { visitorId: $visitorId })
      ON CREATE SET v.firstVisitAt = $now, v.lastVisitAt = $now, v.totalSessions = 1, v.isReturning = false
      MERGE (s:Session { sessionId: $sessionId })
      ON CREATE SET
        s.visitorId = $visitorId,
        s.userId = $userId,
        s.startedAt = $now,
        s.lastActivityAt = $now,
        s.entryPage = $pagePath,
        s.exitPage = $pagePath,
        s.totalPageViews = 0,
        s.durationMs = 0,
        s.activeTimeMs = 0,
        s.idleTimeMs = 0,
        s.status = 'active'
      MERGE (v)-[:STARTED]->(s)
      MERGE (p:Page { path: $pagePath })
      MERGE (e:Event { eventId: $eventId })
      ON CREATE SET
        e.name = $name,
        e.visitorId = $visitorId,
        e.sessionId = $sessionId,
        e.userId = $userId,
        e.pagePath = $pagePath,
        e.timestamp = $now,
        e.metadataJson = $cleanMeta

      MERGE (s)-[:GENERATED]->(e)
      MERGE (e)-[:OCCURRED_ON]->(p)
      SET s.lastActivityAt = $now
    `;
    await writeQuery(cypher, {
      eventId,
      name,
      visitorId,
      sessionId,
      userId,
      pagePath,
      cleanMeta,
      now,
    });
  },

  // ==========================================
  // ADMIN ANALYTICS QUERIES
  // ==========================================

  async getOverview({ startDate = null, endDate = null }) {
    const cypher = `
      MATCH (s:Session)
      WHERE ($startDate IS NULL OR s.startedAt >= $startDate)
        AND ($endDate IS NULL OR s.startedAt <= $endDate)
      WITH collect(s) AS sessions,
           count(s) AS totalSessions,
           sum(coalesce(s.totalPageViews, 0)) AS totalPageViews,
           avg(coalesce(s.durationMs, 0)) AS avgSessionDurationMs,
           avg(coalesce(s.activeTimeMs, 0)) AS avgActiveTimeMs
      UNWIND (CASE WHEN size(sessions) = 0 THEN [null] ELSE sessions END) AS s
      OPTIONAL MATCH (v:Visitor)-[:STARTED]->(s)
      WITH totalSessions, totalPageViews, avgSessionDurationMs, avgActiveTimeMs,
           collect(DISTINCT v) AS visitors,
           collect(DISTINCT s.userId) AS userIds
      RETURN totalSessions,
             totalPageViews,
             coalesce(avgSessionDurationMs, 0) AS avgSessionDurationMs,
             coalesce(avgActiveTimeMs, 0) AS avgActiveTimeMs,
             size([v IN visitors WHERE v IS NOT NULL]) AS uniqueVisitors,
             size([v IN visitors WHERE v IS NOT NULL AND coalesce(v.isReturning, false) = false]) AS newVisitors,
             size([v IN visitors WHERE v IS NOT NULL AND coalesce(v.isReturning, false) = true]) AS returningVisitors,
             size([u IN userIds WHERE u IS NOT NULL]) AS loggedInUsers
    `;
    const records = await readQuery(cypher, { startDate, endDate });
    const row = records?.[0];
    return {
      uniqueVisitors: toNum(row?.get('uniqueVisitors')),
      newVisitors: toNum(row?.get('newVisitors')),
      returningVisitors: toNum(row?.get('returningVisitors')),
      totalSessions: toNum(row?.get('totalSessions')),
      totalPageViews: toNum(row?.get('totalPageViews')),
      loggedInUsers: toNum(row?.get('loggedInUsers')),
      avgSessionDurationMs: Math.round(toNum(row?.get('avgSessionDurationMs'))),
      avgActiveTimeMs: Math.round(toNum(row?.get('avgActiveTimeMs'))),
    };
  },

  async getPageStats({ startDate = null, endDate = null }) {
    const cypher = `
      MATCH (pv:PageView)
      WHERE ($startDate IS NULL OR pv.enteredAt >= $startDate)
        AND ($endDate IS NULL OR pv.enteredAt <= $endDate)
      WITH pv.path AS path,
           max(pv.title) AS title,
           count(DISTINCT pv.visitorId) AS views,
           count(DISTINCT pv.visitorId) AS uniqueVisitors,
           avg(coalesce(pv.durationMs, 0)) AS avgDurationMs,
           avg(coalesce(pv.activeTimeMs, 0)) AS avgActiveTimeMs
      OPTIONAL MATCH (sEntry:Session { entryPage: path })
      WHERE ($startDate IS NULL OR sEntry.startedAt >= $startDate)
        AND ($endDate IS NULL OR sEntry.startedAt <= $endDate)
      WITH path, title, views, uniqueVisitors, avgDurationMs, avgActiveTimeMs, count(sEntry) AS entries
      OPTIONAL MATCH (sExit:Session { exitPage: path })
      WHERE ($startDate IS NULL OR sExit.startedAt >= $startDate)
        AND ($endDate IS NULL OR sExit.startedAt <= $endDate)
      RETURN path, title, views, uniqueVisitors,
             round(coalesce(avgDurationMs, 0)) AS avgDurationMs,
             round(coalesce(avgActiveTimeMs, 0)) AS avgActiveTimeMs,
             entries,
             count(sExit) AS exits
      ORDER BY views DESC
      LIMIT 50
    `;
    const records = await readQuery(cypher, { startDate, endDate });
    return (records || []).map((r) => ({
      path: r.get('path'),
      title: r.get('title') || r.get('path'),
      views: toNum(r.get('views')),
      uniqueVisitors: toNum(r.get('uniqueVisitors')),
      avgDurationMs: toNum(r.get('avgDurationMs')),
      avgActiveTimeMs: toNum(r.get('avgActiveTimeMs')),
      entries: toNum(r.get('entries')),
      exits: toNum(r.get('exits')),
    }));
  },

  async getSessions({ startDate = null, endDate = null, visitorId = null, userId = null, status = null, limit = 50 }) {
    const cypher = `
      MATCH (s:Session)
      WHERE ($startDate IS NULL OR s.startedAt >= $startDate)
        AND ($endDate IS NULL OR s.startedAt <= $endDate)
        AND ($visitorId IS NULL OR s.visitorId = $visitorId)
        AND ($userId IS NULL OR s.userId = $userId)
        AND ($status IS NULL OR s.status = $status)
      OPTIONAL MATCH (u:User { id: s.userId })
      RETURN s {
        .sessionId,
        .visitorId,
        .userId,
        .startedAt,
        .lastActivityAt,
        .endedAt,
        .entryPage,
        .exitPage,
        .totalPageViews,
        .durationMs,
        .activeTimeMs,
        .idleTimeMs,
        .status
      } AS session,
      u.email AS userEmail,
      u.name AS userName
      ORDER BY s.startedAt DESC
      LIMIT $limit
    `;
    const records = await readQuery(cypher, {
      startDate,
      endDate,
      visitorId: visitorId || null,
      userId: userId || null,
      status: status || null,
      limit: neo4j.int(Math.min(Math.max(1, Number(limit) || 50), 200)),
    });
    return (records || []).map((r) => {
      const s = r.get('session');
      return {
        ...s,
        totalPageViews: toNum(s.totalPageViews),
        durationMs: toNum(s.durationMs),
        activeTimeMs: toNum(s.activeTimeMs),
        idleTimeMs: toNum(s.idleTimeMs),
        userEmail: r.get('userEmail') || null,
        userName: r.get('userName') || null,
      };
    });
  },

  async getVisitors({ startDate = null, endDate = null, limit = 50 }) {
    const cypher = `
      MATCH (v:Visitor)
      WHERE ($startDate IS NULL OR v.lastVisitAt >= $startDate)
        AND ($endDate IS NULL OR v.lastVisitAt <= $endDate)
      OPTIONAL MATCH (v)-[:STARTED]->(s:Session)
      WITH v, count(DISTINCT s) AS totalSessions
      OPTIONAL MATCH (v)-[:IDENTIFIED_AS]->(u:User)
      RETURN v {
        .visitorId,
        .firstVisitAt,
        .lastVisitAt,
        .isReturning,
        .userAgentFamily,
        totalSessions: totalSessions
      } AS visitor,
      collect(DISTINCT u.email) AS linkedEmails
      ORDER BY visitor.lastVisitAt DESC
      LIMIT $limit
    `;
    const records = await readQuery(cypher, {
      startDate,
      endDate,
      limit: neo4j.int(Math.min(Math.max(1, Number(limit) || 50), 200)),
    });
    return (records || []).map((r) => {
      const v = r.get('visitor');
      return {
        ...v,
        totalSessions: toNum(v.totalSessions),
        linkedEmails: (r.get('linkedEmails') || []).filter(Boolean),
      };
    });
  },

  async getUsers({ limit = 50 }) {
    const cypher = `
      MATCH (u:User)
      OPTIONAL MATCH (u)-[:PARTICIPATED_IN]->(s:Session)
      WITH u, count(s) AS sessionCount, max(s.startedAt) AS lastSessionAt, sum(coalesce(s.activeTimeMs, 0)) AS totalActiveMs
      RETURN u.id AS id, u.email AS email, u.name AS name, u.role AS role,
             u.selectedProduct AS selectedProduct, u.totalLogins AS totalLogins,
             sessionCount, lastSessionAt, totalActiveMs
      ORDER BY coalesce(lastSessionAt, u.updatedAt, u.createdAt) DESC
      LIMIT $limit
    `;
    const records = await readQuery(cypher, {
      limit: neo4j.int(Math.min(Math.max(1, Number(limit) || 50), 200)),
    });
    return (records || []).map((r) => ({
      id: r.get('id'),
      email: r.get('email'),
      name: r.get('name'),
      role: r.get('role') || 'member',
      selectedProduct: r.get('selectedProduct'),
      totalLogins: toNum(r.get('totalLogins')),
      sessionCount: toNum(r.get('sessionCount')),
      lastSessionAt: r.get('lastSessionAt'),
      totalActiveMs: toNum(r.get('totalActiveMs')),
    }));
  },

  async getUserActivity(userId, { startDate = null, endDate = null } = {}) {
    const userCypher = `
      MATCH (u:User { id: $userId })
      RETURN u.id AS id, u.email AS email, u.name AS name, u.role AS role, u.lastLoginAt AS lastLoginAt
      LIMIT 1
    `;
    const userRes = await readQuery(userCypher, { userId });
    if (!userRes || userRes.length === 0) return null;
    const userRow = userRes[0];

    const sessionsCypher = `
      MATCH (u:User { id: $userId })-[:PARTICIPATED_IN]->(s:Session)
      WHERE ($startDate IS NULL OR s.startedAt >= $startDate)
        AND ($endDate IS NULL OR s.startedAt <= $endDate)
      OPTIONAL MATCH (s)-[:HAS_PAGE_VIEW]->(pv:PageView)
      WITH s, pv ORDER BY pv.sequence ASC
      WITH s, collect(pv { .pageViewId, .path, .title, .sequence, .viewCount, .enteredAt, .durationMs, .activeTimeMs }) AS pageViews
      OPTIONAL MATCH (s)-[:GENERATED]->(e:Event)
      WITH s, pageViews, e ORDER BY e.timestamp ASC
      RETURN s {
        .sessionId, .visitorId, .startedAt, .endedAt, .lastActivityAt,
        .entryPage, .exitPage, .durationMs, .activeTimeMs, .status
      } AS session,
      pageViews,
      collect(e { .eventId, .name, .pagePath, .timestamp, .metadataJson }) AS events
      ORDER BY session.startedAt DESC
      LIMIT 25
    `;
    const sessRes = await readQuery(sessionsCypher, { userId, startDate, endDate });
    const sessions = (sessRes || []).map((r) => {
      const s = r.get('session');
      return {
        ...s,
        durationMs: toNum(s.durationMs),
        activeTimeMs: toNum(s.activeTimeMs),
        pageViews: (r.get('pageViews') || []).filter(Boolean).map((pv) => ({
          ...pv,
          sequence: toNum(pv.sequence),
          viewCount: toNum(pv.viewCount, 1),
          durationMs: toNum(pv.durationMs),
          activeTimeMs: toNum(pv.activeTimeMs),
        })),
        events: (r.get('events') || []).filter(Boolean).map((e) => ({
          ...e,
          metadata: (() => {
            try { return JSON.parse(e.metadataJson || '{}'); } catch { return {}; }
          })(),
        })),
      };
    });

    return {
      user: {
        id: userRow.get('id'),
        email: userRow.get('email'),
        name: userRow.get('name'),
        role: userRow.get('role'),
        lastLoginAt: userRow.get('lastLoginAt'),
      },
      sessions,
    };
  },

  async getSessionDetail(sessionId) {
    const cypher = `
      MATCH (s:Session { sessionId: $sessionId })
      OPTIONAL MATCH (u:User { id: s.userId })
      OPTIONAL MATCH (s)-[:HAS_PAGE_VIEW]->(pv:PageView)
      WITH s, u, pv ORDER BY pv.sequence ASC
      WITH s, u, collect(pv { .pageViewId, .path, .title, .sequence, .viewCount, .enteredAt, .durationMs, .activeTimeMs }) AS pageViews
      OPTIONAL MATCH (s)-[:GENERATED]->(e:Event)
      WITH s, u, pageViews, e ORDER BY e.timestamp ASC
      RETURN s {
        .sessionId, .visitorId, .userId, .startedAt, .endedAt, .lastActivityAt,
        .entryPage, .exitPage, .totalPageViews, .durationMs, .activeTimeMs, .status
      } AS session,
      u.email AS userEmail,
      u.name AS userName,
      pageViews,
      collect(e { .eventId, .name, .pagePath, .timestamp, .metadataJson }) AS events
      LIMIT 1
    `;
    const records = await readQuery(cypher, { sessionId });
    if (!records || records.length === 0) return null;
    const r = records[0];
    const s = r.get('session');
    return {
      session: {
        ...s,
        totalPageViews: toNum(s.totalPageViews),
        durationMs: toNum(s.durationMs),
        activeTimeMs: toNum(s.activeTimeMs),
        userEmail: r.get('userEmail') || null,
        userName: r.get('userName') || null,
      },
      pageViews: (r.get('pageViews') || []).filter(Boolean).map((pv) => ({
        ...pv,
        sequence: toNum(pv.sequence),
        viewCount: toNum(pv.viewCount, 1),
        durationMs: toNum(pv.durationMs),
        activeTimeMs: toNum(pv.activeTimeMs),
      })),
      events: (r.get('events') || []).filter(Boolean).map((e) => ({
        ...e,
        metadata: (() => {
          try { return JSON.parse(e.metadataJson || '{}'); } catch { return {}; }
        })(),
      })),
    };
  },
};
