import express from 'express';

const router = express.Router();

const ALLOWED_LANGS = {
  en: 'en-IN',
  hi: 'hi',
  ta: 'ta',
  kn: 'kn',
  te: 'te',
  ml: 'ml',
};

/**
 * GET /api/tts?lang=kn&text=...
 * Streams regional spoken audio so assistive voice previews work across all browsers,
 * even when the user's OS lacks local regional TTS voice packs.
 */
router.get('/', async (req, res) => {
  const rawLang = String(req.query.lang || 'en').toLowerCase().split('-')[0];
  const tl = ALLOWED_LANGS[rawLang];
  const text = String(req.query.text || '').trim();

  if (!tl) {
    return res.status(400).json({ success: false, message: 'Unsupported language code' });
  }
  if (!text || text.length > 350) {
    return res.status(400).json({ success: false, message: 'Text must be 1-350 characters' });
  }

  try {
    const urls = [
      `https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(text)}`,
      `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(tl)}&q=${encodeURIComponent(text)}`,
    ];

    for (const ttsUrl of urls) {
      try {
        const upstream = await fetch(ttsUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Accept: 'audio/mpeg, audio/*;q=0.9, */*;q=0.8',
            Referer: 'https://translate.google.com/',
          },
        });
        if (upstream.ok) {
          const arrayBuf = await upstream.arrayBuffer();
          if (arrayBuf.byteLength > 256) {
            res.setHeader('Content-Type', 'audio/mpeg');
            res.setHeader('Cache-Control', 'public, max-age=86400');
            return res.send(Buffer.from(arrayBuf));
          }
        }
      } catch {
        // try next TTS URL
      }
    }

    return res.status(502).json({ success: false, message: 'Upstream TTS unavailable' });
  } catch (err) {
    return res.status(502).json({ success: false, message: 'Failed to generate TTS audio' });
  }
});

export default router;
