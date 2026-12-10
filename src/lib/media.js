/**
 * Files live in a private Vercel Blob store, so the browser never gets a direct blob link.
 * The app stores this relative path instead, and /api/v1/uploads/media streams the file after a session check.
 */
const MEDIA_ROUTE = '/api/v1/uploads/media';

/** The app path that serves a private blob, given its pathname (for example "listings/3/abc.png"). */
function mediaUrl(pathname) {
  return `${MEDIA_ROUTE}?p=${encodeURIComponent(pathname)}`;
}

/**
 * Only these prefixes can be served. Report files are limited to their owner and administrators.
 * Returns true when the signed-in user may read the blob at this pathname.
 */
function canReadBlob(pathname, user) {
  if (!pathname || pathname.includes('..') || pathname.startsWith('/')) return false;
  if (pathname.startsWith('listings/') || pathname.startsWith('products/')) return true;
  if (pathname.startsWith('pickups/')) {
    return user.role !== 'household' || pathname.startsWith(`pickups/${user.id}/`);
  }
  if (pathname.startsWith('reports/')) {
    return user.role === 'admin' || pathname.startsWith(`reports/${user.id}/`);
  }
  return false;
}

module.exports = { MEDIA_ROUTE, mediaUrl, canReadBlob };
