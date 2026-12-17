import { Router } from 'express';
import { optionalVerifyToken } from '../middleware/auth.js';
import { AnalyticsService } from '../services/analyticsService.js';

const router = Router();

// Skip all analytics writes when authenticated user is an admin
function skipIfAdmin(req, res, next) {
  if (req.user?.role === 'admin') {
    return res.json({ success: true, skipped: 'admin' });
  }
  next();
}

router.use(optionalVerifyToken, skipIfAdmin);

// Parse beacon JSON or standard JSON body safely
function getPayload(req) {
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return {}; }
  }
  return req.body || {};
}

function detectBrowser(req, provided) {
  if (provided && provided !== 'unknown') return String(provided).slice(0, 60);
  const ua = req.headers['user-agent'] || '';
  if (ua.includes('Edg/')) return 'Edge';
  if (ua.includes('Chrome/')) return 'Chrome';
  if (ua.includes('Firefox/')) return 'Firefox';
  if (ua.includes('Safari/')) return 'Safari';
  return 'Other';
}

router.post('/session/start', optionalVerifyToken, async (req, res) => {
  try {
    const { visitorId, sessionId, entryPage, userAgentFamily } = getPayload(req);
    if (!visitorId || !sessionId) {
      return res.status(400).json({ success: false, message: 'visitorId and sessionId are required.' });
    }
    const result = await AnalyticsService.startSession({
      visitorId: String(visitorId),
      sessionId: String(sessionId),
      userId: req.user?.id || null,
      entryPage: String(entryPage || '/').slice(0, 300),
      userAgentFamily: detectBrowser(req, userAgentFamily),
    });
    return res.json({ success: true, ...result });
  } catch (error) {
    console.error('[Analytics session/start Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to start analytics session.' });
  }
});

router.post('/session/heartbeat', optionalVerifyToken, async (req, res) => {
  try {
    const {
      sessionId,
      visitorId,
      pageViewId,
      durationMs,
      activeTimeMs,
      idleTimeMs,
      pageDurationMs,
      pageActiveTimeMs,
      pageIdleTimeMs,
    } = getPayload(req);

    if (!sessionId || !visitorId) {
      return res.status(400).json({ success: false, message: 'sessionId and visitorId are required.' });
    }

    await AnalyticsService.heartbeat({
      sessionId: String(sessionId),
      visitorId: String(visitorId),
      userId: req.user?.id || null,
      pageViewId: pageViewId ? String(pageViewId) : null,
      durationMs: Number(durationMs) || 0,
      activeTimeMs: Number(activeTimeMs) || 0,
      idleTimeMs: Number(idleTimeMs) || 0,
      pageDurationMs: Number(pageDurationMs) || 0,
      pageActiveTimeMs: Number(pageActiveTimeMs) || 0,
      pageIdleTimeMs: Number(pageIdleTimeMs) || 0,
    });
    return res.json({ success: true });
  } catch (error) {
    console.error('[Analytics session/heartbeat Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Heartbeat failed.' });
  }
});

router.post('/session/end', optionalVerifyToken, async (req, res) => {
  try {
    const { sessionId, exitPage, durationMs, activeTimeMs, idleTimeMs } = getPayload(req);
    if (!sessionId) {
      return res.status(400).json({ success: false, message: 'sessionId is required.' });
    }
    await AnalyticsService.endSession({
      sessionId: String(sessionId),
      exitPage: exitPage ? String(exitPage).slice(0, 300) : null,
      durationMs: Number(durationMs) || 0,
      activeTimeMs: Number(activeTimeMs) || 0,
      idleTimeMs: Number(idleTimeMs) || 0,
    });
    return res.json({ success: true });
  } catch (error) {
    console.error('[Analytics session/end Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to end session.' });
  }
});

router.post('/track', optionalVerifyToken, async (req, res) => {
  try {
    const payload = getPayload(req);
    const { type, visitorId, sessionId } = payload;

    if (!visitorId || !sessionId || !type) {
      return res.status(400).json({ success: false, message: 'type, visitorId, and sessionId are required.' });
    }

    const userId = req.user?.id || null;

    if (type === 'pageview') {
      const { pageViewId, prevPageViewId, path, title } = payload;
      if (!pageViewId || !path) {
        return res.status(400).json({ success: false, message: 'pageViewId and path are required for pageview.' });
      }
      await AnalyticsService.trackPageView({
        visitorId: String(visitorId),
        sessionId: String(sessionId),
        userId,
        pageViewId: String(pageViewId),
        prevPageViewId: prevPageViewId ? String(prevPageViewId) : null,
        path: String(path).slice(0, 300),
        title: String(title || '').slice(0, 200),
        userAgentFamily: detectBrowser(req, payload.userAgentFamily),
      });
      return res.json({ success: true });
    }

    if (type === 'event') {
      const { eventId, name, pagePath, metadata } = payload;
      if (!eventId || !name) {
        return res.status(400).json({ success: false, message: 'eventId and name are required for event.' });
      }
      await AnalyticsService.trackEvent({
        eventId: String(eventId),
        name: String(name).slice(0, 80),
        visitorId: String(visitorId),
        sessionId: String(sessionId),
        userId,
        pagePath: String(pagePath || '/').slice(0, 300),
        metadata: metadata || {},
      });
      return res.json({ success: true });
    }

    return res.status(400).json({ success: false, message: 'Invalid analytics type.' });
  } catch (error) {
    console.error('[Analytics track Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to track analytics.' });
  }
});

export default router;
