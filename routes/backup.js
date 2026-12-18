import express from 'express';
import {
  exportAllNeo4jData,
  runNeo4jBackupToDrive,
  listDriveBackups,
} from '../services/backupService.js';

const router = express.Router();
const VALID_ADMIN_PASSCODES = ['uandwe2026', 'admin'];

/**
 * Authorize either Vercel Cron (Authorization: Bearer CRON_SECRET) or Admin Passcode
 */
function requireBackupAuth(req, res, next) {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  const authHeader = req.headers.authorization || '';
  if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
    return next();
  }

  const passcode =
    req.headers['x-admin-passcode'] ||
    req.body?.passcode ||
    req.query?.passcode;

  if (passcode && VALID_ADMIN_PASSCODES.includes(passcode.toString().trim())) {
    return next();
  }

  return res.status(401).json({
    success: false,
    message: 'Unauthorized: Valid CRON_SECRET Bearer token or Admin Passcode required.',
  });
}

/**
 * @route   GET /api/backup/run  (and POST /api/backup/run)
 * @desc    Export all Neo4j nodes/relationships, upload to Google Drive, keep latest 5 daily backups
 * @access  Protected (Vercel Cron Secret or Admin Passcode)
 */
async function handleRunBackup(req, res) {
  try {
    const retention = Number(req.query?.retention) || 5;
    const label = req.query?.label ? String(req.query.label).trim() : null;
    const result = await runNeo4jBackupToDrive({ retentionCount: retention, label });
    res.json({
      success: true,
      message: 'Neo4j per-label backups uploaded to Google Drive successfully',
      ...result,
    });
  } catch (error) {
    console.error('[Backup Route Error - RUN]:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to run Neo4j backup to Google Drive',
      error: error.message,
    });
  }
}

router.get('/run', requireBackupAuth, handleRunBackup);
router.post('/run', requireBackupAuth, handleRunBackup);

/**
 * @route   GET /api/backup/list
 * @desc    List current Neo4j backup files stored in Google Drive
 * @access  Protected (Vercel Cron Secret or Admin Passcode)
 */
router.get('/list', requireBackupAuth, async (req, res) => {
  try {
    const result = await listDriveBackups();
    res.json(result);
  } catch (error) {
    console.error('[Backup Route Error - LIST]:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to list Google Drive backups',
      error: error.message,
    });
  }
});

/**
 * @route   GET /api/backup/export
 * @desc    Download a direct JSON export of all Neo4j nodes and relationships
 * @access  Protected (Vercel Cron Secret or Admin Passcode)
 */
router.get('/export', requireBackupAuth, async (req, res) => {
  try {
    const payload = await exportAllNeo4jData();
    const filename = `uandwelabs_neo4j_backup_${payload.exportedDateIst}.json`;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(JSON.stringify(payload, null, 2));
  } catch (error) {
    console.error('[Backup Route Error - EXPORT]:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to export Neo4j backup',
      error: error.message,
    });
  }
});

export default router;
