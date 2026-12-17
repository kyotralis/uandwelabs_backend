import nodemailer from 'nodemailer';

let transporter = null;

// Initialize Gmail SMTP transporter if credentials are provided in .env
function getTransporter() {
  if (transporter) return transporter;

  const emailUser = process.env.EMAIL_USER?.trim();
  const emailPass = process.env.EMAIL_PASS ? process.env.EMAIL_PASS.replace(/\s+/g, '') : null;

  if (!emailUser || !emailPass) {
    return null;
  }

  transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    pool: true,
    maxConnections: 5,
    maxMessages: 100,
    auth: {
      user: emailUser,
      pass: emailPass,
    },
  });

  return transporter;
}

/**
 * Send 6-digit OTP verification email to user
 * @param {string} toEmail 
 * @param {string} otpCode 
 * @param {string} userName 
 * @param {boolean} isResend
 * @returns {Promise<{ delivered: boolean, preview?: string }>}
 */
export async function sendOtpEmail(toEmail, otpCode, userName = 'there', isResend = false) {
  const mailer = getTransporter();

  const emailSubject = isResend
    ? `${otpCode} is your NEW UandWe Labs verification code`
    : `${otpCode} is your UandWe Labs verification code`;

  const emailDescription = isResend
    ? 'You requested a new verification code for your UandWe Labs sign-in. Please enter the updated 6-digit code below.'
    : 'You recently initiated sign-in to your UandWe Labs platform account. Please use the verification code below to confirm your identity.';

  // HTML email template
  const htmlContent = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Your UandWe Labs Verification Code</title>
      <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; margin: 0; padding: 0; color: #1e293b; }
        .container { max-width: 520px; margin: 40px auto; background-color: #ffffff; border-radius: 20px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 10px 30px rgba(0,0,0,0.06); }
        .header { background-color: #0c1017; padding: 32px 36px; text-align: left; }
        .logo-text { font-size: 19px; font-weight: 700; color: #ffffff; letter-spacing: 0.05em; text-transform: uppercase; }
        .logo-sub { color: #f97316; font-weight: 600; }
        .content { padding: 40px 36px; }
        .greeting { font-size: 18px; font-weight: 600; color: #0f172a; margin-bottom: 12px; }
        .desc { font-size: 14px; line-height: 1.6; color: #64748b; margin-bottom: 28px; }
        .otp-box { background: #f8fafc; border: 2px dashed #cbd5e1; border-radius: 14px; padding: 22px; text-align: center; margin-bottom: 28px; }
        .otp-number { font-size: 34px; font-weight: 800; letter-spacing: 8px; color: #0f172a; font-family: ui-monospace, Menlo, Monaco, Consolas, monospace; }
        .otp-expiry { font-size: 12px; color: #94a3b8; margin-top: 8px; font-weight: 500; }
        .security-note { font-size: 12px; line-height: 1.6; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 20px; margin-top: 10px; }
        .footer { background-color: #f8fafc; padding: 20px 36px; text-align: center; font-size: 11px; color: #94a3b8; border-top: 1px solid #e2e8f0; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <div class="logo-text">UANDWE<span class="logo-sub">LABS</span></div>
        </div>
        <div class="content">
          <div class="greeting">Hi ${userName},</div>
          ${isResend ? '<div style="margin-bottom: 14px;"><span style="background: #ffedd5; color: #c2410c; padding: 4px 10px; border-radius: 8px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em;">Updated Security Code</span></div>' : ''}
          <p class="desc">
            ${emailDescription}
          </p>
          <div class="otp-box">
            <div class="otp-number">${otpCode}</div>
            <div class="otp-expiry">This single-use code expires in 5 minutes</div>
          </div>
          <p class="security-note">
            If you did not request this authentication code, you can safely disregard this email. Never share this code with anyone.
          </p>
        </div>
        <div class="footer">
          &copy; ${new Date().getFullYear()} UandWe Labs Inc. All rights reserved. &bull; Secure Two-Factor Authentication
        </div>
      </div>
    </body>
    </html>
  `;

  const textContent = `${isResend ? 'Updated Code: ' : ''}Your UandWe Labs verification code is: ${otpCode}. It expires in 5 minutes. If you did not request this, please disregard.`;

if (!mailer) {
  throw new Error(
    'Email service is not configured. Check EMAIL_USER and EMAIL_PASS.'
  );
}

try {
  const fromSender =
    process.env.EMAIL_FROM ||
    `"UandWe Labs Security" <${process.env.EMAIL_USER}>`;

  const info = await mailer.sendMail({
    from: fromSender,
    to: toEmail,
    subject: emailSubject,
    text: textContent,
    html: htmlContent,
  });

  console.log(
    `[Email Service] OTP sent successfully. MessageId: ${info.messageId}`
  );

  return {
    delivered: true,
    messageId: info.messageId,
  };

} catch (err) {
  console.error('[Email Service Error]:', err.message);
  throw err;
}
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Send a direct homepage contact inquiry email to the UandWe Labs desk.
 * @param {{ name: string, email: string, message: string, recipient?: string }} payload
 */
export async function sendContactInquiryEmail({ name, email, message, recipient }) {
  const mailer = getTransporter();
  if (!mailer) {
    throw new Error('Email service is not configured. Check EMAIL_USER and EMAIL_PASS.');
  }

  const targetEmail = (recipient || process.env.CONTACT_RECIPIENT_EMAIL || 'recruit@uandwelabs.com').trim();
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim();
  const cleanMessage = String(message || '').trim();

  const safeName = escapeHtml(cleanName);
  const safeEmail = escapeHtml(cleanEmail);
  const safeMessageHtml = escapeHtml(cleanMessage).replace(/\r?\n/g, '<br />');

  const emailSubject = `Website Inquiry from ${cleanName}`;
  const htmlContent = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>New Website Inquiry</title>
    </head>
    <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #f8fafc; margin: 0; padding: 24px; color: #1e293b;">
      <div style="max-width: 560px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0;">
        <div style="background-color: #0c1017; padding: 28px 32px;">
          <div style="font-size: 18px; font-weight: 700; color: #ffffff; letter-spacing: 0.08em; text-transform: uppercase;">UANDWE <span style="color: #f97316;">LABS</span></div>
          <div style="font-size: 12px; color: #94a3b8; margin-top: 6px; letter-spacing: 0.04em; text-transform: uppercase;">New Conversation Inquiry</div>
        </div>
        <div style="padding: 32px;">
          <table style="width: 100%; border-collapse: collapse; margin-bottom: 24px;">
            <tr>
              <td style="padding: 8px 0; font-size: 12px; color: #64748b; text-transform: uppercase; width: 110px;">Name</td>
              <td style="padding: 8px 0; font-size: 15px; font-weight: 600; color: #0f172a;">${safeName}</td>
            </tr>
            <tr>
              <td style="padding: 8px 0; font-size: 12px; color: #64748b; text-transform: uppercase;">Reply Email</td>
              <td style="padding: 8px 0; font-size: 15px; color: #0f172a;"><a href="mailto:${safeEmail}" style="color: #0f172a;">${safeEmail}</a></td>
            </tr>
          </table>
          <div style="font-size: 12px; color: #64748b; text-transform: uppercase; margin-bottom: 8px;">Message</div>
          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 18px; font-size: 14px; line-height: 1.65; color: #1e293b;">
            ${safeMessageHtml}
          </div>
        </div>
      </div>
    </body>
    </html>
  `;

  const textContent = `New Website Inquiry\n\nName: ${cleanName}\nReply Email: ${cleanEmail}\n\nMessage:\n${cleanMessage}`;

  const fromSender =
    process.env.EMAIL_FROM ||
    `"UandWe Labs Website" <${process.env.EMAIL_USER}>`;

  const info = await mailer.sendMail({
    from: fromSender,
    to: targetEmail,
    replyTo: cleanEmail,
    subject: emailSubject,
    text: textContent,
    html: htmlContent,
  });

  console.log(`[Email Service] Contact inquiry sent to ${targetEmail}. MessageId: ${info.messageId}`);

  return {
    delivered: true,
    messageId: info.messageId,
    recipient: targetEmail,
  };
}


