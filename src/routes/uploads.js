const express = require('express');
const { Router } = require('express');
const { Readable } = require('node:stream');
const { put, get } = require('@vercel/blob');
const { requireAuth } = require('../middleware/auth');
const { createRateLimiter, parseLimitEnv } = require('../middleware/rate-limit');
const { mediaUrl, canReadBlob } = require('../lib/media');

const router = Router();

const MAX_BYTES = 5 * 1024 * 1024;
const uploadMax = parseLimitEnv('UPLOAD_IMAGE_RATE_LIMIT', 20);
const uploadLimiter = createRateLimiter({
  name: 'upload-image',
  max: uploadMax,
  windowMs: 60 * 60 * 1000,
  message: `Image upload limit reached (${uploadMax} per hour). Please wait before uploading another photo.`,
});
const TYPES = {
  'image/jpeg': { ext: 'jpg', magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { ext: 'png', magic: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  'image/webp': {
    ext: 'webp',
    magic: (b) => b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP',
  },
};

function normalizeImageType(header) {
  const raw = String(header || '').toLowerCase().split(';')[0].trim();
  return raw === 'image/jpg' ? 'image/jpeg' : raw;
}

// Raw image bytes. The Content-Type header says which format; the file signature is checked too.
router.post(
  '/image',
  requireAuth(['household', 'municipal_officer', 'recycler']),
  uploadLimiter,
  express.raw({ type: ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'], limit: MAX_BYTES }),
  async (req, res) => {
    const contentType = normalizeImageType(req.headers['content-type']);
    const type = TYPES[contentType];
    if (!type) {
      return res.status(415).json({ message: 'Upload a JPEG, PNG or WebP image.' });
    }
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(422).json({ message: 'The image is empty.', errors: { image: ['Choose an image file.'] } });
    }
    if (!type.magic(req.body)) {
      return res.status(422).json({
        message: 'The file is not a valid image of that type.',
        errors: { image: ['Choose a valid image.'] },
      });
    }
    if (!process.env.BLOB_READ_WRITE_TOKEN) {
      return res.status(503).json({ message: 'Image storage is not configured on this server.' });
    }

    const prefix = req.user.role === 'household'
      ? 'pickups'
      : (req.user.role === 'recycler' ? 'products' : 'listings');
    const name = `${prefix}/${req.user.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${type.ext}`;
    try {
      const blob = await put(name, req.body, { access: 'private', contentType, addRandomSuffix: true });
      return res.status(201).json({ url: mediaUrl(blob.pathname) });
    } catch (error) {
      console.error('Blob upload failed:', error);
      return res.status(502).json({ message: 'Could not upload photo to storage. Please try again.' });
    }
  },
);

// Streams a private blob to a signed-in user who is allowed to read it.
router.get('/media', requireAuth(), async (req, res) => {
  const pathname = String(req.query.p || '');
  if (!canReadBlob(pathname, req.user)) return res.status(404).json({ message: 'File not found.' });

  const result = await get(pathname, { access: 'private' });
  if (!result || result.statusCode !== 200) return res.status(404).json({ message: 'File not found.' });

  res.setHeader('Content-Type', result.blob.contentType || 'application/octet-stream');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  if (pathname.startsWith('reports/')) {
    res.setHeader('Content-Disposition', `attachment; filename="${pathname.split('/').pop()}"`);
  }
  Readable.fromWeb(result.stream).pipe(res);
  return undefined;
});

// An oversized body is reported in the same shape as other errors.
// eslint-disable-next-line no-unused-vars
router.use((error, req, res, next) => {
  if (error.type === 'entity.too.large') {
    return res.status(413).json({
      message: 'The image is larger than 5 MB.',
      errors: { image: ['Choose an image under 5 MB.'] },
    });
  }
  return next(error);
});

module.exports = router;
