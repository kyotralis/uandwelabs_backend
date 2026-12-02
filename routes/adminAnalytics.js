import { Router } from 'express';
import { requireAdminPasscode } from '../middleware/auth.js';
import { AnalyticsService } from '../services/analyticsService.js';

const router = Router();

// All admin analytics routes require valid Admin Passcode
router.use(requireAdminPasscode);

router.get('/overview', async (req, res) => {
  try {
    const { startDate = null, endDate = null } = req.query;
    const overview = await AnalyticsService.getOverview({ startDate, endDate });
    return res.json({ success: true, overview });
  } catch (error) {
    console.error('[Admin Analytics overview Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load overview.' });
  }
});

router.get('/pages', async (req, res) => {
  try {
    const { startDate = null, endDate = null } = req.query;
    const pages = await AnalyticsService.getPageStats({ startDate, endDate });
    return res.json({ success: true, pages });
  } catch (error) {
    console.error('[Admin Analytics pages Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load page stats.' });
  }
});

router.get('/sessions', async (req, res) => {
  try {
    const { startDate = null, endDate = null, visitorId = null, userId = null, status = null, limit = 50 } = req.query;
    const sessions = await AnalyticsService.getSessions({ startDate, endDate, visitorId, userId, status, limit });
    return res.json({ success: true, sessions });
  } catch (error) {
    console.error('[Admin Analytics sessions Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load sessions.' });
  }
});

router.get('/sessions/:sessionId', async (req, res) => {
  try {
    const detail = await AnalyticsService.getSessionDetail(req.params.sessionId);
    if (!detail) {
      return res.status(404).json({ success: false, message: 'Session not found.' });
    }
    return res.json({ success: true, ...detail });
  } catch (error) {
    console.error('[Admin Analytics session detail Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load session flow.' });
  }
});

router.get('/visitors', async (req, res) => {
  try {
    const { startDate = null, endDate = null, limit = 50 } = req.query;
    const visitors = await AnalyticsService.getVisitors({ startDate, endDate, limit });
    return res.json({ success: true, visitors });
  } catch (error) {
    console.error('[Admin Analytics visitors Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load visitors.' });
  }
});

router.get('/users', async (req, res) => {
  try {
    const { limit = 50 } = req.query;
    const users = await AnalyticsService.getUsers({ limit });
    return res.json({ success: true, users });
  } catch (error) {
    console.error('[Admin Analytics users Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load users.' });
  }
});

router.get('/users/:id/activity', async (req, res) => {
  try {
    const { startDate = null, endDate = null } = req.query;
    const activity = await AnalyticsService.getUserActivity(req.params.id, { startDate, endDate });
    if (!activity) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }
    return res.json({ success: true, ...activity });
  } catch (error) {
    console.error('[Admin Analytics user activity Error]:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load user activity.' });
  }
});

export default router;
