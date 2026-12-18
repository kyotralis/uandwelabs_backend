import neo4j from 'neo4j-driver';
import { readQuery } from '../config/neo4j.js';

const BACKUP_FILE_PREFIX = 'uandwelabs_';
const BACKUP_FILENAME_REGEX = /^uandwelabs_([A-Za-z0-9_]+)_(\d{4}-\d{2}-\d{2})(?:\.(?:csv|json))?$/;
const DEFAULT_FOLDER_NAME = 'UandWeLabs Neo4j Backups';
const DEFAULT_RETENTION_COUNT = 5;
const GOOGLE_SHEET_MIME = 'application/vnd.google-apps.spreadsheet';

/**
 * Format a cell value cleanly for CSV (Excel / Google Sheets compatible)
 */
function formatCsvCell(value) {
  if (value === null || value === undefined) return '';
  let str;
  if (Array.isArray(value)) {
    str = value.every((v) => v === null || typeof v !== 'object')
      ? value.join(', ')
      : JSON.stringify(value);
  } else if (typeof value === 'object') {
    str = JSON.stringify(value);
  } else {
    str = String(value);
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Convert an array of Neo4j node objects into a clean, human-readable CSV table
 */
function nodesToCsv(labelNodes) {
  const keySet = new Set();
  for (const node of labelNodes) {
    for (const key of Object.keys(node.properties || {})) {
      keySet.add(key);
    }
  }
  // Put common readable columns first if present
  const priorityOrder = ['id', 'page', 'name', 'email', 'action', 'sectionNames', 'changes', 'changedFields', 'updatedBy', 'updatedAt', 'createdAt'];
  const propKeys = Array.from(keySet).sort((a, b) => {
    const ia = priorityOrder.indexOf(a);
    const ib = priorityOrder.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });

  const headers = [...propKeys];
  const lines = [headers.map(formatCsvCell).join(',')];

  for (const node of labelNodes) {
    const props = node.properties || {};
    const row = propKeys.map((k) => formatCsvCell(props[k]));
    lines.push(row.join(','));
  }

  return lines.join('\r\n');
}

/**
 * Convert Neo4j relationships into a clean CSV table
 */
function relationshipsToCsv(relationships) {
  const keySet = new Set();
  for (const rel of relationships) {
    for (const key of Object.keys(rel.properties || {})) {
      keySet.add(key);
    }
  }
  const propKeys = Array.from(keySet).sort();
  const headers = ['type', 'startNodeElementId', 'endNodeElementId', ...propKeys];
  const lines = [headers.map(formatCsvCell).join(',')];

  for (const rel of relationships) {
    const props = rel.properties || {};
    const row = [
      formatCsvCell(rel.type),
      formatCsvCell(rel.startNodeElementId),
      formatCsvCell(rel.endNodeElementId),
      ...propKeys.map((k) => formatCsvCell(props[k])),
    ];
    lines.push(row.join(','));
  }

  return lines.join('\r\n');
}

/**
 * Convert Neo4j driver values (DateTime, Date, Integer, etc.) into plain JSON-serializable values
 */
function serializeNeo4jValue(value) {
  if (value === null || value === undefined) return value;
  if (neo4j.isInt(value)) {
    return value.inSafeRange() ? value.toNumber() : value.toString();
  }
  if (
    neo4j.isDate(value) ||
    neo4j.isDateTime(value) ||
    neo4j.isLocalDateTime(value) ||
    neo4j.isTime(value) ||
    neo4j.isLocalTime(value) ||
    neo4j.isDuration(value)
  ) {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map(serializeNeo4jValue);
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = serializeNeo4jValue(v);
    }
    return out;
  }
  return value;
}

/**
 * Return current date (YYYY-MM-DD) and full ISO timestamp in Indian Standard Time (+05:30)
 */
function getIstDateInfo(date = new Date()) {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const shifted = new Date(date.getTime() + istOffsetMs);
  const iso = shifted.toISOString();
  return {
    dateIst: iso.slice(0, 10),
    timestampIst: `${iso.slice(0, 19)}+05:30`,
  };
}

/**
 * Export all nodes (and grouped by label) and all relationships from Neo4j
 */
export async function exportAllNeo4jData() {
  const [nodeRecords, relRecords] = await Promise.all([
    readQuery(
      `MATCH (n)
       RETURN elementId(n) AS elementId, labels(n) AS labels, properties(n) AS properties`
    ),
    readQuery(
      `MATCH (a)-[r]->(b)
       RETURN elementId(a) AS startNodeElementId,
              elementId(b) AS endNodeElementId,
              type(r) AS type,
              properties(r) AS properties`
    ),
  ]);

  const { dateIst, timestampIst } = getIstDateInfo();
  const labelCounts = {};
  const nodesByLabel = {};

  const nodes = (nodeRecords || []).map((rec) => {
    const labels = rec.get('labels') || [];
    const primaryLabel = labels[0] || 'Unlabeled';
    const serializedNode = {
      elementId: rec.get('elementId'),
      labels,
      properties: serializeNeo4jValue(rec.get('properties') || {}),
    };

    for (const label of labels.length > 0 ? labels : ['Unlabeled']) {
      labelCounts[label] = (labelCounts[label] || 0) + 1;
    }

    if (!nodesByLabel[primaryLabel]) {
      nodesByLabel[primaryLabel] = [];
    }
    nodesByLabel[primaryLabel].push(serializedNode);

    return serializedNode;
  });

  const relationships = (relRecords || []).map((rec) => ({
    startNodeElementId: rec.get('startNodeElementId'),
    endNodeElementId: rec.get('endNodeElementId'),
    type: rec.get('type'),
    properties: serializeNeo4jValue(rec.get('properties') || {}),
  }));

  return {
    version: 2,
    exportedAtUtc: new Date().toISOString(),
    exportedAtIst: timestampIst,
    exportedDateIst: dateIst,
    timezone: 'Asia/Kolkata (IST)',
    database: process.env.NEO4J_DATABASE || 'neo4j',
    summary: {
      totalNodes: nodes.length,
      totalRelationships: relationships.length,
      labelCounts,
    },
    nodesByLabel,
    nodes,
    relationships,
  };
}

/**
 * Exchange Google OAuth refresh token for a short-lived Drive access token
 */
async function getDriveAccessToken() {
  const clientId = process.env.GDRIVE_CLIENT_ID;
  const clientSecret = process.env.GDRIVE_CLIENT_SECRET;
  const refreshToken = process.env.GDRIVE_REFRESH_TOKEN;

  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error(
      'Google Drive credentials missing. Set GDRIVE_CLIENT_ID, GDRIVE_CLIENT_SECRET, and GDRIVE_REFRESH_TOKEN.'
    );
  }

  const body = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });

  const json = await res.json();
  if (!res.ok || !json.access_token) {
    throw new Error(
      `Failed to refresh Google Drive token: ${json.error_description || json.error || res.status}`
    );
  }

  return json.access_token;
}

/**
 * Resolve configured GDRIVE_FOLDER_ID or auto-create/reuse "UandWeLabs Neo4j Backups" folder
 */
async function resolveBackupFolderId(accessToken) {
  const configured = (process.env.GDRIVE_FOLDER_ID || '').trim();
  if (configured) return configured;

  const query = `name='${DEFAULT_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const searchUrl = `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name)&pageSize=1`;
  const searchRes = await fetch(searchUrl, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const searchJson = await searchRes.json();
  if (!searchRes.ok) {
    throw new Error(`Failed searching Drive folder: ${searchJson.error?.message || searchRes.status}`);
  }

  if (searchJson.files && searchJson.files.length > 0) {
    return searchJson.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: DEFAULT_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
    }),
  });
  const createJson = await createRes.json();
  if (!createRes.ok || !createJson.id) {
    throw new Error(`Failed creating Drive folder: ${createJson.error?.message || createRes.status}`);
  }
  return createJson.id;
}

/**
 * List backup files inside the Drive backup folder sorted newest-first
 */
async function fetchDriveBackupFiles(accessToken, folderId) {
  const query = `'${folderId}' in parents and name contains '${BACKUP_FILE_PREFIX}' and trashed=false`;
  const url =
    `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(query)}` +
    `&orderBy=name desc&fields=files(id,name,createdTime,modifiedTime,size,webViewLink)&pageSize=200`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(`Failed listing Drive backups: ${json.error?.message || res.status}`);
  }
  return (json.files || []).filter((f) => BACKUP_FILENAME_REGEX.test(f.name));
}

/**
 * Upload (or overwrite same-day) CSV data as a Native Google Sheet in Google Drive
 */
async function uploadBackupFile(
  accessToken,
  folderId,
  filename,
  fileContent,
  existingFileId = null,
  targetMimeType = GOOGLE_SHEET_MIME
) {
  const boundary = `uandwe_backup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const metadata = existingFileId
    ? { name: filename, mimeType: targetMimeType }
    : { name: filename, mimeType: targetMimeType, parents: [folderId] };

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: text/csv; charset=UTF-8\r\n\r\n` +
    `${fileContent}\r\n` +
    `--${boundary}--`;

  const uploadUrl = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=multipart&fields=id,name,createdTime,modifiedTime,size,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,createdTime,modifiedTime,size,webViewLink`;

  const res = await fetch(uploadUrl, {
    method: existingFileId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });

  const json = await res.json();
  if (!res.ok || !json.id) {
    throw new Error(`Google Drive upload failed for ${filename}: ${json.error?.message || res.status}`);
  }
  return json;
}

/**
 * Run async tasks in small parallel batches to stay fast under serverless limits
 */
async function runInBatches(items, batchSize, handler) {
  const results = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const chunkResults = await Promise.all(chunk.map(handler));
    results.push(...chunkResults);
  }
  return results;
}

/**
 * Keep only the newest `retentionCount` daily backup files PER label and delete older ones
 */
async function enforcePerLabelRetention(accessToken, folderId, retentionCount = DEFAULT_RETENTION_COUNT) {
  const files = await fetchDriveBackupFiles(accessToken, folderId);
  const filesByLabel = {};

  for (const file of files) {
    const match = file.name.match(BACKUP_FILENAME_REGEX);
    if (!match) continue;
    const label = match[1];
    if (!filesByLabel[label]) filesByLabel[label] = [];
    filesByLabel[label].push(file);
  }

  const kept = [];
  const toDelete = [];

  for (const [label, labelFiles] of Object.entries(filesByLabel)) {
    // Sort descending by filename date (YYYY-MM-DD)
    labelFiles.sort((a, b) => b.name.localeCompare(a.name));
    kept.push(
      ...labelFiles.slice(0, retentionCount).map((f) => ({
        label,
        id: f.id,
        name: f.name,
        size: f.size,
        webViewLink: f.webViewLink,
      }))
    );
    toDelete.push(...labelFiles.slice(retentionCount).map((f) => ({ label, ...f })));
  }

  const deleted = await runInBatches(toDelete, 5, async (file) => {
    const delRes = await fetch(`https://www.googleapis.com/drive/v3/files/${file.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (delRes.ok || delRes.status === 204) {
      return { label: file.label, id: file.id, name: file.name };
    }
    console.warn(`[Backup Service] Could not delete old backup ${file.name}: HTTP ${delRes.status}`);
    return null;
  });

  return {
    keptCount: kept.length,
    deleted: deleted.filter(Boolean),
  };
}

/**
 * Run Neo4j export, upload a separate file per node label (plus Relationships) to Google Drive,
 * and enforce 5-day rolling retention per label.
 */
export async function runNeo4jBackupToDrive({
  retentionCount = DEFAULT_RETENTION_COUNT,
  label = null,
  skipIfExistsToday = false,
} = {}) {
  const exportPayload = await exportAllNeo4jData();
  const dateIst = exportPayload.exportedDateIst;

  const accessToken = await getDriveAccessToken();
  const folderId = await resolveBackupFolderId(accessToken);
  const existingFiles = await fetchDriveBackupFiles(accessToken, folderId);
  const existingByName = new Map(existingFiles.map((f) => [f.name, f.id]));

  // Count existing files per label in Drive for clear status logging
  const existingCountByLabel = {};
  for (const file of existingFiles) {
    const m = file.name.match(BACKUP_FILENAME_REGEX);
    if (m) {
      existingCountByLabel[m[1]] = (existingCountByLabel[m[1]] || 0) + 1;
    }
  }

  // Build separate Native Google Sheets per node label (+ Relationships)
  const artifacts = [];
  for (const [nodeLabel, labelNodes] of Object.entries(exportPayload.nodesByLabel)) {
    if (label && label !== nodeLabel) continue;
    const safeLabel = nodeLabel.replace(/[^A-Za-z0-9_]/g, '_');
    const filename = `${BACKUP_FILE_PREFIX}${safeLabel}_${dateIst}`;
    artifacts.push({
      label: nodeLabel,
      safeLabel,
      filename,
      count: labelNodes.length,
      content: nodesToCsv(labelNodes),
    });
  }

  if (!label || label === 'Relationships') {
    const relFilename = `${BACKUP_FILE_PREFIX}Relationships_${dateIst}`;
    artifacts.push({
      label: 'Relationships',
      safeLabel: 'Relationships',
      filename: relFilename,
      count: exportPayload.relationships.length,
      content: relationshipsToCsv(exportPayload.relationships),
    });
  }

  const skippedFiles = [];
  const toUpload = [];

  for (const art of artifacts) {
    console.log(`[${art.label}] Checking initial backup status...`);
    const existingId = existingByName.get(art.filename) || null;

    if (skipIfExistsToday && existingId) {
      const countInDrive = Math.min(existingCountByLabel[art.safeLabel] || 1, retentionCount);
      console.log(`[${art.label}] Initial backup not needed (already backed up today).`);
      console.log(`[${art.label}] 📁 Backups in Drive: ${countInDrive}/${retentionCount} max`);
      skippedFiles.push({ label: art.label, filename: art.filename, reason: 'already_backed_up_today' });
      continue;
    }

    console.log(`[${art.label}] Initial backup needed, starting...`);
    if (art.count === 0) {
      console.log(`[${art.label}] No data found for backup`);
      skippedFiles.push({ label: art.label, filename: art.filename, reason: 'no_data' });
      continue;
    }

    toUpload.push({ ...art, existingId });
  }

  const uploadedFiles = await runInBatches(toUpload, 5, async (art) => {
    const driveFile = await uploadBackupFile(
      accessToken,
      folderId,
      art.filename,
      art.content,
      art.existingId
    );
    const prevCount = existingCountByLabel[art.safeLabel] || 0;
    const nextCount = Math.min(art.existingId ? prevCount : prevCount + 1, retentionCount);
    console.log(`[${art.label}] ✅ Backed up ${art.count} item(s) → ${art.filename}`);
    console.log(`[${art.label}] 📁 Backups in Drive: ${nextCount}/${retentionCount} max`);
    return {
      label: art.label,
      filename: art.filename,
      count: art.count,
      updatedExistingSameDay: Boolean(art.existingId),
      id: driveFile.id,
      size: driveFile.size,
      webViewLink: driveFile.webViewLink,
    };
  });

  const retention = await enforcePerLabelRetention(accessToken, folderId, retentionCount);

  return {
    success: true,
    exportedAtIst: exportPayload.exportedAtIst,
    exportedDateIst: dateIst,
    folderId,
    filesUploaded: uploadedFiles.length,
    filesSkipped: skippedFiles.length,
    uploadedFiles,
    skippedFiles,
    summary: exportPayload.summary,
    retention,
  };
}

/**
 * List current Neo4j backup files stored in Google Drive
 */
export async function listDriveBackups() {
  const accessToken = await getDriveAccessToken();
  const folderId = await resolveBackupFolderId(accessToken);
  const files = await fetchDriveBackupFiles(accessToken, folderId);
  return {
    success: true,
    folderId,
    count: files.length,
    files,
  };
}
