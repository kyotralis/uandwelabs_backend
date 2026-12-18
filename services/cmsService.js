import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { writeQuery, readQuery } from '../config/neo4j.js';
import { DEFAULT_CMS_DATA } from '../data/defaultCms.js';
import { isCloudinaryConfigured, uploadToCloudinary } from '../config/cloudinary.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Local JSON file path for ultra-resilient persistence
const DATA_DIR = path.resolve(__dirname, '../data');
const CMS_JSON_PATH = path.join(DATA_DIR, 'cmsData.json');

// Frontend and Admin public folder paths for uploaded media assets
const FRONTEND_PUBLIC_DIR = path.resolve(__dirname, '../../../frontend/public');
const ADMIN_PUBLIC_DIR = path.resolve(__dirname, '../../../admin/public');

// Canonical list of CMS pages/sections stored as separate Neo4j CmsPage nodes
export const CMS_PAGE_KEYS = Object.keys(DEFAULT_CMS_DATA);

// Dedicated Neo4j label per page so each page's change logs stay completely separate
export const PAGE_LOG_LABELS = {
  settings: 'SettingsLog',
  home: 'HomeLog',
  aura: 'AuraLog',
  ananda: 'AnandaLog',
  dara: 'DaraLog',
  blogs: 'BlogsLog',
  careers: 'CareersLog',
  about: 'AboutLog',
  privacyPolicy: 'PrivacyPolicyLog',
  termsOfService: 'TermsOfServiceLog',
};

function getPageLogLabel(page) {
  const label = PAGE_LOG_LABELS[page];
  if (!label) {
    throw new Error(`No log label configured for CMS page "${page}"`);
  }
  return label;
}

/**
 * Validate whether a string is a supported CMS page key
 */
export function isValidCmsPage(page) {
  return typeof page === 'string' && CMS_PAGE_KEYS.includes(page);
}

/**
 * Deterministic JSON serialization (sorted object keys) for accurate page diffing
 */
function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      const val = value[key];
      if (val !== undefined) {
        sorted[key] = canonicalize(val);
      }
    }
    return sorted;
  }
  return value;
}

function stableStringify(value) {
  return JSON.stringify(canonicalize(value));
}

/**
 * Identify top-level keys inside a page that changed between two versions
 */
function getChangedFields(prevPage, nextPage) {
  if (prevPage === undefined || prevPage === null) {
    if (nextPage && typeof nextPage === 'object' && !Array.isArray(nextPage)) {
      return Object.keys(nextPage);
    }
    return ['*'];
  }
  if (
    typeof prevPage !== 'object' ||
    typeof nextPage !== 'object' ||
    Array.isArray(prevPage) ||
    Array.isArray(nextPage)
  ) {
    return stableStringify(prevPage) === stableStringify(nextPage) ? [] : ['*'];
  }

  const allKeys = new Set([...Object.keys(prevPage), ...Object.keys(nextPage)]);
  const changed = [];
  for (const key of allKeys) {
    if (stableStringify(prevPage[key]) !== stableStringify(nextPage[key])) {
      changed.push(key);
    }
  }
  return changed;
}

const joinHeadingParts = (...parts) =>
  parts
    .map((p) => (typeof p === 'string' ? p.trim() : ''))
    .filter(Boolean)
    .join(' ');

const SECTION_HEADING_MAP = {
  settings: {
    header: () => 'Header',
    footer: () => 'Footer',
    commonCta: (d) => d?.commonCta?.title || 'Common Call-to-Action',
    blogsHero: () => 'Blogs Hero Section',
    companyName: () => 'Company & Contact Settings',
    contactEmail: () => 'Company & Contact Settings',
    contactPhone: () => 'Company & Contact Settings',
    officeAddress: () => 'Company & Contact Settings',
    socialLinks: () => 'Company & Contact Settings',
    footerTagline: () => 'Company & Contact Settings',
    logo: () => 'Company & Contact Settings',
  },
  home: {
    hero: () => 'Hero Section',
    heroSlides: () => 'Hero Section',
    beliefs: (d) =>
      d?.beliefs?.title ||
      joinHeadingParts(d?.beliefs?.title1, d?.beliefs?.title2) ||
      'What We Believe In',
    geoSpatial: (d) =>
      [d?.geoSpatial?.title, d?.geoSpatial?.subtitle].filter(Boolean).join(' - ') ||
      'Ananda - Geo Spatial',
    geoSpatialSlides: (d) =>
      [d?.geoSpatial?.title, d?.geoSpatial?.subtitle].filter(Boolean).join(' - ') ||
      'Ananda - Geo Spatial',
    healthcare: (d) =>
      [d?.healthcare?.title, d?.healthcare?.subtitle].filter(Boolean).join(' - ') ||
      'Dara - Healthcare',
    healthcareSlides: (d) =>
      [d?.healthcare?.title, d?.healthcare?.subtitle].filter(Boolean).join(' - ') ||
      'Dara - Healthcare',
    metrics: () => 'Metrics',
    contactSection: (d) => d?.contactSection?.title || 'Start a Conversation.',
  },
  ananda: {
    header: () => 'Hero Section',
    heroSlides: () => 'Hero Section',
    heroDefaultTitle: () => 'Hero Section',
    heroCommercialFallbackDesc: () => 'Hero Section',
    heroResidentialFallbackDesc: () => 'Hero Section',
    scheduleSimulation: () => 'Hero Section',
    coreTitle: (d) => d?.coreTitle || 'The Architecture of Innovation',
    features: (d) => d?.coreTitle || 'The Architecture of Innovation',
    capabilities: (d) => d?.coreTitle || 'The Architecture of Innovation',
    duality: () => 'Residential & Commercial Duality',
    perspectivesTitle: (d) => d?.perspectivesTitle || 'Architect & Engineering Perspectives',
    testimonials: (d) => d?.perspectivesTitle || 'Architect & Engineering Perspectives',
    caseStudiesTitle: (d) => d?.caseStudiesTitle || 'Built on Ananda',
    mosaicStudies: (d) => d?.caseStudiesTitle || 'Built on Ananda',
    caseStudies: (d) => d?.caseStudiesTitle || 'Built on Ananda',
    cta: (d) => d?.cta?.title || 'Ready to shape the future?',
  },
  dara: {
    header: () => 'Hero Section',
    heroSlides: () => 'Hero Section',
    heroTitle: () => 'Hero Section',
    heroDesc: () => 'Hero Section',
    heroButtonText: () => 'Hero Section',
    clock: (d) => d?.clock?.clockSectionTitle || 'Talking Clock & Built-In Speaker',
    gallery: () => 'Gallery',
    architectureTitle: (d) => d?.architectureTitle || 'The Architecture of Senior Autonomy',
    features: (d) => d?.architectureTitle || 'The Architecture of Senior Autonomy',
    pillarsTitle: (d) =>
      joinHeadingParts(d?.pillarsTitle?.line1, d?.pillarsTitle?.line2) ||
      'Designed Around Human Needs.',
    pillars: (d) =>
      joinHeadingParts(d?.pillarsTitle?.line1, d?.pillarsTitle?.line2) ||
      'Designed Around Human Needs.',
    privacy: (d) =>
      joinHeadingParts(d?.privacy?.headingLine1, d?.privacy?.headingLine2) ||
      'Your Space. Your Privacy. Your Independence.',
    purpose: (d) =>
      joinHeadingParts(d?.purpose?.line1, d?.purpose?.line2) ||
      'Built for Dignity. Designed for Independence.',
    cta: (d) => d?.cta?.title || 'Bring Dignity to Every Room',
  },
  aura: {
    header: () => 'Hero Section',
    heroSlides: () => 'Hero Section',
    heroTitle: () => 'Hero Section',
    heroDesc: () => 'Hero Section',
    heroButtonText: () => 'Hero Section',
    board: (d) =>
      [d?.board?.title, d?.board?.subtitle].filter(Boolean).join(' - ') || 'Aura - Physical AI',
    boardSlides: (d) =>
      [d?.board?.title, d?.board?.subtitle].filter(Boolean).join(' - ') || 'Aura - Physical AI',
    gallery: () => 'Hardware Gallery',
    architectureTitle: (d) => d?.architectureTitle || 'The Architecture of Autonomous Edge Silicon',
    features: (d) => d?.architectureTitle || 'The Architecture of Autonomous Edge Silicon',
    pillarsTitle: (d) =>
      joinHeadingParts(d?.pillarsTitle?.line1, d?.pillarsTitle?.line2) ||
      'Designed Around Critical Missions.',
    pillars: (d) =>
      joinHeadingParts(d?.pillarsTitle?.line1, d?.pillarsTitle?.line2) ||
      'Designed Around Critical Missions.',
    security: (d) =>
      joinHeadingParts(d?.security?.headingLine1, d?.security?.headingLine2) ||
      'Zero Cloud Reliance. Absolute Sovereignty.',
    purpose: (d) =>
      joinHeadingParts(d?.purpose?.line1, d?.purpose?.line2) ||
      'Built for Reliability. Engineered for the Edge.',
    cta: (d) => d?.cta?.title || 'Deploy Edge Silicon on Your Perimeter',
  },
  about: {
    hero: () => 'Hero Section',
    mission: (d) => d?.mission?.title || 'Technology Made for Real Life',
    studioStories: () => 'Where Ideas Take Shape',
    lifecycleSteps: () => 'The Engineering Lifecycle',
    team: () => 'Team',
    perspectives: () => 'Peer & Partner Perspectives',
    cta: (d) => d?.cta?.title || 'Ready to Build What Truly Matters?',
  },
  careers: {
    hero: () => 'Hero Section',
    convictions: () => 'How We Work',
    lifeBenches: () => 'Life Inside UANDWE LABS',
    items: () => 'Open Positions',
    careers: () => 'Open Positions',
    benefits: () => 'Benefits & Research Benches',
    cta: (d) => d?.cta?.title || 'Careers Call-to-Action',
  },
  privacyPolicy: {
    hero: (d) => d?.hero?.headline || 'Privacy Policy',
    sections: () => 'Privacy Policy Clauses',
    contact: () => 'Privacy Contact Desk',
    contactEmail: () => 'Privacy Contact Desk',
  },
  termsOfService: {
    hero: (d) => d?.hero?.headline || 'Terms of Service',
    articles: () => 'Terms of Service Articles',
    contact: () => 'Legal Contact Desk',
    contactEmail: () => 'Legal Contact Desk',
  },
};

/**
 * Convert changed internal field keys into human-readable page section headings
 */
function resolveChangedSectionNames(page, changedFieldKeys, pageData) {
  if (page === 'blogs') return ['Blogs & Articles'];
  if (page === 'careers' && Array.isArray(pageData)) return ['Open Positions'];

  const pageMap = SECTION_HEADING_MAP[page] || {};
  const names = new Set();

  for (const key of changedFieldKeys || []) {
    if (key === '*') {
      names.add(page === 'careers' ? 'Open Positions' : `${page} Content`);
      continue;
    }
    const resolver = pageMap[key];
    const resolved = resolver ? resolver(pageData) : key;
    if (resolved && String(resolved).trim()) {
      names.add(String(resolved).trim());
    }
  }

  return names.size > 0 ? Array.from(names) : [`${page} Content`];
}

function formatDiffValue(val) {
  if (val === undefined) return '(none)';
  if (val === null) return 'null';
  const str = typeof val === 'string' ? val : JSON.stringify(val);
  const trimmed = str.length > 140 ? `${str.slice(0, 140)}...` : str;
  return typeof val === 'string' ? `"${trimmed}"` : trimmed;
}

/**
 * Build human-readable "field: old -> new" entries for what actually changed
 */
function collectValueDiffs(prevVal, nextVal, prefix = '', out = [], maxEntries = 25) {
  if (out.length >= maxEntries) return out;
  if (stableStringify(prevVal) === stableStringify(nextVal)) return out;

  const isPrevObj = prevVal !== null && typeof prevVal === 'object';
  const isNextObj = nextVal !== null && typeof nextVal === 'object';

  if (!isPrevObj || !isNextObj) {
    out.push(`${prefix || 'value'}: ${formatDiffValue(prevVal)} → ${formatDiffValue(nextVal)}`);
    return out;
  }

  if (Array.isArray(prevVal) && Array.isArray(nextVal)) {
    const maxLen = Math.max(prevVal.length, nextVal.length);
    for (let i = 0; i < maxLen && out.length < maxEntries; i++) {
      if (i >= prevVal.length) {
        out.push(`${prefix}[${i}]: (added) ${formatDiffValue(nextVal[i])}`);
      } else if (i >= nextVal.length) {
        out.push(`${prefix}[${i}]: (removed) ${formatDiffValue(prevVal[i])}`);
      } else {
        collectValueDiffs(prevVal[i], nextVal[i], `${prefix}[${i}]`, out, maxEntries);
      }
    }
    return out;
  }

  if (Array.isArray(prevVal) !== Array.isArray(nextVal)) {
    out.push(`${prefix || 'value'}: ${formatDiffValue(prevVal)} → ${formatDiffValue(nextVal)}`);
    return out;
  }

  const allKeys = new Set([...Object.keys(prevVal), ...Object.keys(nextVal)]);
  for (const key of allKeys) {
    if (out.length >= maxEntries) break;
    const childPath = prefix ? `${prefix}.${key}` : key;
    collectValueDiffs(prevVal[key], nextVal[key], childPath, out, maxEntries);
  }

  return out;
}

/**
 * Ensure data directory and fallback JSON file exist
 */
function ensureDataFile() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(CMS_JSON_PATH)) {
      fs.writeFileSync(CMS_JSON_PATH, JSON.stringify(DEFAULT_CMS_DATA, null, 2), 'utf8');
    }
  } catch (err) {
    // Read-only filesystem in Vercel/serverless environments - ignore safely
  }
}

/**
 * Deep merge utility to ensure nested structures and slide arrays are never lost
 */
export function deepMerge(target, source) {
  if (!source || typeof source !== 'object') return target;
  const result = Array.isArray(target) ? [...target] : { ...target };
  for (const key of Object.keys(source)) {
    const srcVal = source[key];
    const tgtVal = target?.[key];
    if (srcVal === undefined || srcVal === null) continue;
    if (Array.isArray(srcVal)) {
      result[key] = srcVal.length > 0 ? srcVal : (tgtVal && tgtVal.length > 0 ? tgtVal : srcVal);
    } else if (typeof srcVal === 'object' && typeof tgtVal === 'object' && !Array.isArray(tgtVal)) {
      result[key] = deepMerge(tgtVal, srcVal);
    } else {
      result[key] = srcVal;
    }
  }
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    for (const key of Object.keys(target)) {
      if (!(key in result) || result[key] === undefined) {
        result[key] = target[key];
      }
    }
  }
  return result;
}

/**
 * Clean up legacy or deprecated items from data structures
 */
function sanitizeCmsData(data) {
  if (!data || typeof data !== 'object') return data;

  // Unnest data if accidentally wrapped in { data: ... }
  while (data.data && typeof data.data === 'object' && !Array.isArray(data.data)) {
    const inner = data.data;
    delete data.data;
    delete data.source;
    delete data.updatedAt;
    Object.assign(data, inner);
  }
  delete data.data;
  delete data.source;
  delete data.updatedAt;

  if (data.aura?.gallery && Array.isArray(data.aura.gallery)) {
    data.aura.gallery = data.aura.gallery.filter(
      (item) => !item.title?.toLowerCase().includes('biomimetic')
    );
  }
  if (data.dara?.gallery && Array.isArray(data.dara.gallery) && data.dara.gallery.length > 2) {
    data.dara.gallery = data.dara.gallery.slice(0, 2);
  }
  return data;
}

/**
 * Read CMS data from local file cache
 */
function readLocalCmsData() {
  ensureDataFile();
  try {
    if (fs.existsSync(CMS_JSON_PATH)) {
      const raw = fs.readFileSync(CMS_JSON_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      return sanitizeCmsData(deepMerge(DEFAULT_CMS_DATA, parsed));
    }
  } catch (err) {
    console.error('[CMS Service] Error reading local CMS file:', err.message);
  }
  return sanitizeCmsData(DEFAULT_CMS_DATA);
}

/**
 * Write CMS data to local file cache
 */
function writeLocalCmsData(data) {
  ensureDataFile();
  try {
    fs.writeFileSync(CMS_JSON_PATH, JSON.stringify(data, null, 2), 'utf8');
    return true;
  } catch (err) {
    console.error('[CMS Service] Error writing local CMS file:', err.message);
    return false;
  }
}

/**
 * Helper to enforce timeouts on external queries
 */
function withTimeout(promise, ms = 8000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Operation timed out after ${ms}ms`)), ms)),
  ]);
}

/**
 * Read all CmsPage nodes from Neo4j
 */
async function readNeo4jPages() {
  const records = await withTimeout(
    readQuery(
      `MATCH (p:CmsPage)
       RETURN p.page AS page, p.payload AS payload, toString(p.updatedAt) AS updatedAt, p.updatedBy AS updatedBy`
    ),
    8000
  );

  const pages = {};
  const pageMeta = {};
  for (const rec of records || []) {
    const page = rec.get('page');
    const payloadStr = rec.get('payload');
    if (!page || !payloadStr) continue;
    try {
      pages[page] = JSON.parse(payloadStr);
      pageMeta[page] = {
        updatedAt: rec.get('updatedAt') || null,
        updatedBy: rec.get('updatedBy') || null,
      };
    } catch (parseErr) {
      console.warn(`[CMS Service] Failed parsing CmsPage "${page}":`, parseErr.message);
    }
  }

  return { pages, pageMeta };
}

/**
 * Read legacy single-node CmsDocument (used only for automatic one-time migration)
 */
async function readLegacyNeo4jDocument() {
  const records = await withTimeout(
    readQuery(
      `MATCH (c:CmsDocument { id: 'uandwe_cms_main' })
       RETURN c.payload AS payload, toString(c.updatedAt) AS updatedAt, c.updatedBy AS updatedBy
       LIMIT 1`
    ),
    8000
  );

  if (!records || records.length === 0) return null;
  const payloadStr = records[0].get('payload');
  if (!payloadStr) return null;

  return {
    data: JSON.parse(payloadStr),
    updatedAt: records[0].get('updatedAt') || null,
    updatedBy: records[0].get('updatedBy') || 'migration',
  };
}

/**
 * Persist changed CmsPage nodes and append per-page log nodes (e.g. AnandaLog, DaraLog) for real edits
 */
async function writeNeo4jPageUpdates(updates, updatedBy = 'admin', action = 'UPDATE') {
  if (!updates || updates.length === 0) return {};

  const formatted = updates.map((item) => {
    const fieldKeys = item.changedFields || ['*'];
    const sectionNames = resolveChangedSectionNames(item.page, fieldKeys, item.data);
    return {
      page: item.page,
      payload: JSON.stringify(item.data),
      fieldKeys,
      sectionNames,
      changes: item.changes || [],
    };
  });

  let records = [];
  if (action === 'MIGRATE') {
    records = await withTimeout(
      writeQuery(
        `UNWIND $updates AS item
         MERGE (p:CmsPage { page: item.page })
         SET p.id = 'uandwe_cms_' + item.page,
             p.payload = item.payload,
             p.updatedAt = datetime(),
             p.updatedBy = $updatedBy
         RETURN p.page AS page, toString(p.updatedAt) AS updatedAt, p.updatedBy AS updatedBy`,
        { updates: formatted, updatedBy }
      ),
      10000
    );
  } else {
    const perPageResults = await withTimeout(
      Promise.all(
        formatted.map((item) => {
          const logLabel = getPageLogLabel(item.page);
          const idPrefix = logLabel.toLowerCase();
          return writeQuery(
            `MERGE (p:CmsPage { page: $page })
             SET p.id = 'uandwe_cms_' + $page,
                 p.payload = $payload,
                 p.updatedAt = datetime(),
                 p.updatedBy = $updatedBy
             WITH p
             OPTIONAL MATCH (existing)-[:FOR_PAGE]->(p)
             WITH p, count(existing) AS existingCount
             SET p.logSeq = CASE
               WHEN p.logSeq IS NULL THEN existingCount + 1
               ELSE p.logSeq + 1
             END
             WITH p
             CREATE (l:${logLabel} {
               id: $idPrefix + '_' + toString(p.logSeq),
               page: $page,
               action: $action,
               sectionNames: $sectionNames,
               changedFields: $sectionNames,
               changes: $changes,
               fieldKeys: $fieldKeys,
               updatedBy: $updatedBy,
               updatedAt: datetime()
             })
             CREATE (l)-[:FOR_PAGE]->(p)
             RETURN p.page AS page, toString(p.updatedAt) AS updatedAt, p.updatedBy AS updatedBy, l.id AS logId`,
            {
              page: item.page,
              payload: item.payload,
              idPrefix,
              action,
              sectionNames: item.sectionNames,
              changes: item.changes,
              fieldKeys: item.fieldKeys,
              updatedBy,
            }
          );
        })
      ),
      10000
    );
    records = perPageResults.flat();
  }

  const updatedMeta = {};
  for (const rec of records || []) {
    const page = rec.get('page');
    updatedMeta[page] = {
      updatedAt: rec.get('updatedAt') || new Date().toISOString(),
      updatedBy: rec.get('updatedBy') || updatedBy,
    };
  }
  return updatedMeta;
}

/**
 * Compute latest updatedAt ISO string across pageMeta entries
 */
function getLatestTimestamp(pageMeta) {
  let latest = null;
  for (const meta of Object.values(pageMeta || {})) {
    if (meta?.updatedAt && (!latest || meta.updatedAt > latest)) {
      latest = meta.updatedAt;
    }
  }
  return latest || new Date().toISOString();
}

/**
 * Fetch current CMS content across all pages (Neo4j CmsPage nodes with automatic legacy migration & file fallback)
 */
export async function getCmsContent() {
  ensureDataFile();
  const localData = readLocalCmsData();

  try {
    const { pages, pageMeta } = await readNeo4jPages();
    const existingKeys = Object.keys(pages);

    if (existingKeys.length > 0) {
      // Backfill any newly introduced page keys from legacy doc or local/default data
      const missingKeys = CMS_PAGE_KEYS.filter((k) => !(k in pages));
      if (missingKeys.length > 0) {
        let legacyData = null;
        try {
          legacyData = (await readLegacyNeo4jDocument())?.data || null;
        } catch {}

        const backfillUpdates = [];
        for (const key of missingKeys) {
          const fallbackVal = legacyData?.[key] ?? localData?.[key] ?? DEFAULT_CMS_DATA[key];
          pages[key] = fallbackVal;
          backfillUpdates.push({
            page: key,
            data: fallbackVal,
            changedFields: getChangedFields(null, fallbackVal),
          });
        }
        try {
          const addedMeta = await writeNeo4jPageUpdates(backfillUpdates, 'system_migration', 'MIGRATE');
          Object.assign(pageMeta, addedMeta);
        } catch (backfillErr) {
          console.warn('[CMS Service] Could not backfill missing CmsPage nodes:', backfillErr.message);
        }
      }

      const merged = sanitizeCmsData(deepMerge(DEFAULT_CMS_DATA, pages));
      if (!merged.privacyPolicy && localData?.privacyPolicy) {
        merged.privacyPolicy = localData.privacyPolicy;
      }
      if (!merged.termsOfService && localData?.termsOfService) {
        merged.termsOfService = localData.termsOfService;
      }

      writeLocalCmsData(merged);
      return {
        data: merged,
        source: 'neo4j',
        updatedAt: getLatestTimestamp(pageMeta),
        pageMeta,
      };
    }

    // No CmsPage nodes exist yet -> migrate once from legacy CmsDocument or local cache
    const legacy = await readLegacyNeo4jDocument();
    const baseData = legacy?.data
      ? sanitizeCmsData(deepMerge(DEFAULT_CMS_DATA, legacy.data))
      : localData;

    if (!baseData.privacyPolicy && localData?.privacyPolicy) {
      baseData.privacyPolicy = localData.privacyPolicy;
    }
    if (!baseData.termsOfService && localData?.termsOfService) {
      baseData.termsOfService = localData.termsOfService;
    }

    const migrationUpdates = CMS_PAGE_KEYS.map((page) => ({
      page,
      data: baseData[page],
      changedFields: getChangedFields(null, baseData[page]),
    }));

    const migratedMeta = await writeNeo4jPageUpdates(
      migrationUpdates,
      legacy?.updatedBy || 'system_migration',
      'MIGRATE'
    );

    writeLocalCmsData(baseData);
    return {
      data: baseData,
      source: 'neo4j',
      updatedAt: getLatestTimestamp(migratedMeta),
      pageMeta: migratedMeta,
    };
  } catch (neoErr) {
    console.warn('[CMS Service] Neo4j read unavailable, using local file cache:', neoErr.message);
  }

  return {
    data: localData,
    source: 'local_file',
    updatedAt: new Date().toISOString(),
    pageMeta: {},
  };
}

/**
 * Fetch a single CMS page/section by key
 */
export async function getCmsPage(page) {
  if (!isValidCmsPage(page)) {
    throw new Error(`Invalid CMS page "${page}". Expected one of: ${CMS_PAGE_KEYS.join(', ')}`);
  }

  const localData = readLocalCmsData();

  try {
    const records = await withTimeout(
      readQuery(
        `MATCH (p:CmsPage { page: $page })
         RETURN p.payload AS payload, toString(p.updatedAt) AS updatedAt, p.updatedBy AS updatedBy
         LIMIT 1`,
        { page }
      ),
      8000
    );

    if (records && records.length > 0) {
      const payloadStr = records[0].get('payload');
      if (payloadStr) {
        const parsed = JSON.parse(payloadStr);
        const sanitized = sanitizeCmsData(
          deepMerge({ [page]: DEFAULT_CMS_DATA[page] }, { [page]: parsed })
        );
        return {
          page,
          data: sanitized[page],
          source: 'neo4j',
          updatedAt: records[0].get('updatedAt') || new Date().toISOString(),
          updatedBy: records[0].get('updatedBy') || null,
        };
      }
    }

    // Trigger full read/migration if CmsPage nodes have not been created yet
    const full = await getCmsContent();
    return {
      page,
      data: full.data[page],
      source: full.source,
      updatedAt: full.pageMeta?.[page]?.updatedAt || full.updatedAt,
      updatedBy: full.pageMeta?.[page]?.updatedBy || null,
    };
  } catch (neoErr) {
    console.warn(`[CMS Service] Neo4j single-page read unavailable for "${page}":`, neoErr.message);
  }

  return {
    page,
    data: localData[page],
    source: 'local_file',
    updatedAt: new Date().toISOString(),
    updatedBy: null,
  };
}

/**
 * Ensure Neo4j has CmsPage nodes initialized from legacy CmsDocument or local cache
 */
async function ensureNeo4jBaseline(previousLocalData) {
  const { pages, pageMeta } = await readNeo4jPages();
  if (Object.keys(pages).length > 0) {
    return { existingPages: pages, existingMeta: pageMeta, wasInitialSeed: false };
  }

  const legacy = await readLegacyNeo4jDocument().catch(() => null);
  const baselinePages = legacy?.data
    ? sanitizeCmsData(deepMerge(DEFAULT_CMS_DATA, legacy.data))
    : previousLocalData;

  const seedItems = CMS_PAGE_KEYS.map((key) => ({
    page: key,
    data: baselinePages[key] ?? DEFAULT_CMS_DATA[key],
    changedFields: getChangedFields(null, baselinePages[key] ?? DEFAULT_CMS_DATA[key]),
  }));

  const seededMeta = await writeNeo4jPageUpdates(
    seedItems,
    legacy?.updatedBy || 'system_migration',
    'MIGRATE'
  );

  return {
    existingPages: baselinePages,
    existingMeta: seededMeta,
    wasInitialSeed: true,
  };
}

/**
 * Persist updated CMS content (Dual-write: Local File + Page-wise Neo4j diffed writes)
 */
export async function updateCmsContent(nextData, updatedBy = 'admin', options = {}) {
  if (!nextData || typeof nextData !== 'object') {
    throw new Error('Invalid CMS content payload');
  }

  const previousLocalData = readLocalCmsData();
  const merged = sanitizeCmsData(deepMerge(DEFAULT_CMS_DATA, nextData));
  const now = new Date().toISOString();

  // 1. Immediately write to local file for zero-loss reliability
  writeLocalCmsData(merged);

  // 2. Diff against current Neo4j page nodes and update ONLY pages that actually changed
  let neo4jSaved = false;
  let updatedPages = [];
  let pageMeta = {};

  try {
    const { existingPages, existingMeta, wasInitialSeed } = await ensureNeo4jBaseline(previousLocalData);
    pageMeta = { ...existingMeta };

    const pageUpdates = [];
    for (const page of CMS_PAGE_KEYS) {
      const prevVal = existingPages[page];
      const nextVal = merged[page];
      const nodeMissing = !(page in existingPages) && !wasInitialSeed;

      if (nodeMissing || stableStringify(prevVal) !== stableStringify(nextVal)) {
        pageUpdates.push({
          page,
          data: nextVal,
          changedFields: getChangedFields(prevVal, nextVal),
          changes: collectValueDiffs(prevVal, nextVal),
        });
      }
    }

    if (pageUpdates.length > 0) {
      const writtenMeta = await writeNeo4jPageUpdates(
        pageUpdates,
        updatedBy,
        options.action || 'UPDATE'
      );
      Object.assign(pageMeta, writtenMeta);
      updatedPages = pageUpdates.map((u) => u.page);
    }

    neo4jSaved = true;
  } catch (neoErr) {
    console.warn('[CMS Service] Neo4j write failed or timed out (saved to local file):', neoErr.message);
  }

  return {
    success: true,
    source: neo4jSaved ? 'neo4j' : 'local_file',
    updatedAt: neo4jSaved ? getLatestTimestamp(pageMeta) : now,
    updatedPages,
    pageMeta,
    data: merged,
  };
}

/**
 * Update a single CMS page/section independently
 */
export async function updateCmsPage(page, pageData, updatedBy = 'admin') {
  if (!isValidCmsPage(page)) {
    throw new Error(`Invalid CMS page "${page}". Expected one of: ${CMS_PAGE_KEYS.join(', ')}`);
  }
  if (pageData === undefined || pageData === null || typeof pageData !== 'object') {
    throw new Error(`Invalid payload for CMS page "${page}"`);
  }

  const previousLocalData = readLocalCmsData();
  const mergedPageWrapper = sanitizeCmsData(
    deepMerge({ [page]: DEFAULT_CMS_DATA[page] }, { [page]: pageData })
  );
  const nextPageVal = mergedPageWrapper[page];

  // Update local JSON cache for this page
  const nextFullLocal = { ...previousLocalData, [page]: nextPageVal };
  writeLocalCmsData(nextFullLocal);

  let neo4jSaved = false;
  let changed = false;
  let updatedAt = new Date().toISOString();
  let finalUpdatedBy = updatedBy;

  try {
    const { existingPages, existingMeta } = await ensureNeo4jBaseline(previousLocalData);
    const prevVal = existingPages[page];

    if (!(page in existingPages) || stableStringify(prevVal) !== stableStringify(nextPageVal)) {
      const writtenMeta = await writeNeo4jPageUpdates(
        [
          {
            page,
            data: nextPageVal,
            changedFields: getChangedFields(prevVal, nextPageVal),
            changes: collectValueDiffs(prevVal, nextPageVal),
          },
        ],
        updatedBy,
        'UPDATE'
      );
      changed = true;
      updatedAt = writtenMeta[page]?.updatedAt || updatedAt;
      finalUpdatedBy = writtenMeta[page]?.updatedBy || updatedBy;
    } else if (existingMeta[page]) {
      updatedAt = existingMeta[page].updatedAt || updatedAt;
      finalUpdatedBy = existingMeta[page].updatedBy || updatedBy;
    }

    neo4jSaved = true;
  } catch (neoErr) {
    console.warn(`[CMS Service] Neo4j single-page write failed for "${page}":`, neoErr.message);
  }

  return {
    success: true,
    page,
    changed,
    source: neo4jSaved ? 'neo4j' : 'local_file',
    updatedAt,
    updatedBy: finalUpdatedBy,
    data: nextPageVal,
  };
}

/**
 * Fetch CMS audit history logs (all pages or filtered by page)
 */
export async function getCmsHistory({ page = null, limit = 50 } = {}) {
  if (page && !isValidCmsPage(page)) {
    throw new Error(`Invalid CMS page "${page}". Expected one of: ${CMS_PAGE_KEYS.join(', ')}`);
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);

  try {
    const records = await withTimeout(
      readQuery(
        `MATCH (l)-[:FOR_PAGE]->(p:CmsPage)
         WHERE $page IS NULL OR p.page = $page
         RETURN l.id AS id,
                COALESCE(l.page, p.page) AS page,
                l.action AS action,
                COALESCE(l.sectionNames, l.changedFields) AS sectionNames,
                l.changedFields AS changedFields,
                l.changes AS changes,
                l.fieldKeys AS fieldKeys,
                l.updatedBy AS updatedBy,
                toString(l.updatedAt) AS updatedAt
         ORDER BY l.updatedAt DESC
         LIMIT toInteger($limit)`,
        { page: page || null, limit: safeLimit }
      ),
      8000
    );

    const history = (records || []).map((rec) => ({
      id: rec.get('id'),
      page: rec.get('page'),
      action: rec.get('action'),
      sectionNames: rec.get('sectionNames') || [],
      changedFields: rec.get('changedFields') || [],
      changes: rec.get('changes') || [],
      fieldKeys: rec.get('fieldKeys') || [],
      updatedBy: rec.get('updatedBy'),
      updatedAt: rec.get('updatedAt'),
    }));

    return {
      success: true,
      source: 'neo4j',
      history,
    };
  } catch (neoErr) {
    console.warn('[CMS Service] Could not fetch CMS change history:', neoErr.message);
    return {
      success: false,
      source: 'local_file',
      history: [],
    };
  }
}

/**
 * Reset CMS content back to Default System Seed
 */
export async function resetCmsContent(updatedBy = 'admin') {
  return await updateCmsContent(DEFAULT_CMS_DATA, updatedBy, { action: 'RESET' });
}

/**
 * Save an uploaded media file (e.g. image from admin console)
 */
export async function saveMediaUpload(filename, base64Data, previousUrl = null) {
  if (!filename || !base64Data) {
    throw new Error('Filename and base64Data are required');
  }

  // 1. If Cloudinary is configured, upload to Cloudinary and clean up previous image
  if (isCloudinaryConfigured()) {
    try {
      console.log(`[CMS Service] Uploading ${filename} to Cloudinary...`);
      const cldResult = await uploadToCloudinary(base64Data, filename, previousUrl);
      console.log(`[CMS Service] Cloudinary upload successful: ${cldResult.url}`);
      return {
        success: true,
        filename: filename,
        path: cldResult.url,
        provider: 'cloudinary',
        public_id: cldResult.public_id,
        size: cldResult.bytes,
      };
    } catch (cldErr) {
      console.warn('[CMS Service] Cloudinary upload failed, falling back to local file storage:', cldErr.message);
    }
  }

  // 2. Ensure frontend public dir exists
  if (!fs.existsSync(FRONTEND_PUBLIC_DIR)) {
    fs.mkdirSync(FRONTEND_PUBLIC_DIR, { recursive: true });
  }

  // Clean filename: remove slashes, spaces to underscores
  const cleanName = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
  const ext = path.extname(cleanName).toLowerCase();
  const allowedExtensions = ['.jpg', '.jpeg', '.png', '.webp', '.svg', '.gif'];

  if (!allowedExtensions.includes(ext)) {
    throw new Error(`File extension "${ext}" not supported. Use JPG, PNG, WEBP, or SVG.`);
  }

  // Remove data URL prefix if present (e.g. data:image/png;base64,...)
  const base64Clean = base64Data.replace(/^data:image\/[a-z]+;base64,/, '');
  const buffer = Buffer.from(base64Clean, 'base64');

  // Prevent overwriting: if exists, append timestamp
  let finalName = cleanName;
  let targetPath = path.join(FRONTEND_PUBLIC_DIR, finalName);

  if (fs.existsSync(targetPath)) {
    const baseWithoutExt = path.basename(cleanName, ext);
    finalName = `${baseWithoutExt}_${Date.now()}${ext}`;
    targetPath = path.join(FRONTEND_PUBLIC_DIR, finalName);
  }

  fs.writeFileSync(targetPath, buffer);
  try {
    if (!fs.existsSync(ADMIN_PUBLIC_DIR)) {
      fs.mkdirSync(ADMIN_PUBLIC_DIR, { recursive: true });
    }
    fs.writeFileSync(path.join(ADMIN_PUBLIC_DIR, finalName), buffer);
  } catch (err) {
    console.warn('[CMS Service] Note: could not mirror upload to admin/public:', err.message);
  }
  console.log(`[CMS Service] Saved uploaded media asset: ${finalName} (${buffer.length} bytes)`);

  return {
    success: true,
    filename: finalName,
    path: `/${finalName}`,
    size: buffer.length,
  };
}
