import express from 'express';
import crypto from 'node:crypto';
import { sendContactInquiryEmail } from '../services/emailService.js';
import { getCmsContent } from '../services/cmsService.js';
import { writeQuery } from '../config/neo4j.js';

const router = express.Router();
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * POST /api/contact
 * Sends a homepage inquiry email directly to the configured contactSection recipient (default: recruit@uandwelabs.com).
 */
router.post('/', async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim();
    const message = String(req.body?.message || '').trim();

    if (!name || !email || !message) {
      return res.status(400).json({
        success: false,
        message: 'Please provide your name, email, and message.',
      });
    }

    if (name.length > 120 || email.length > 200 || message.length > 5000) {
      return res.status(400).json({
        success: false,
        message: 'Input exceeds allowed character length.',
      });
    }

    if (!EMAIL_PATTERN.test(email)) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid email address.',
      });
    }

    let configuredRecipient = '';
    try {
      const cms = await getCmsContent();
      const candidate = String(cms?.data?.home?.contactSection?.recipientEmail || '').trim();
      if (candidate && EMAIL_PATTERN.test(candidate)) {
        configuredRecipient = candidate;
      }
    } catch {
      // Fallback safely to default recipient
    }

    const targetRecipient = configuredRecipient || process.env.CONTACT_RECIPIENT_EMAIL || 'recruit@uandwelabs.com';

    const result = await sendContactInquiryEmail({
      name,
      email,
      message,
      recipient: targetRecipient,
    });

    try {
      await writeQuery(
        `
          CREATE (c:ContactInquiry {
            id: $id,
            name: $name,
            email: $email,
            message: $message,
            recipient: $recipient,
            messageId: $messageId,
            createdAt: $createdAt
          })
        `,
        {
          id: `inq_${crypto.randomUUID()}`,
          name,
          email: email.toLowerCase(),
          message,
          recipient: result.recipient || targetRecipient,
          messageId: result.messageId || null,
          createdAt: new Date().toISOString(),
        }
      );
    } catch (dbErr) {
      console.warn('[Contact DB Save Warning]:', dbErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Your inquiry has been sent successfully.',
      recipient: result.recipient,
      messageId: result.messageId,
    });
  } catch (error) {
    console.error('[Contact Route Error]:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Failed to send your message. Please try again shortly.',
    });
  }
});

export default router;
