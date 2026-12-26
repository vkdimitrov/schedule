/** Turns a failure of the update library into a sentence for the user. */

const NETWORK = /net::ERR_|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH/;
const NOT_PUBLISHED = new Set(['ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND', 'ERR_UPDATER_NO_PUBLISHED_VERSIONS', 'HTTP_ERROR_404']);

/**
 * @param downloading the failure happened while fetching the new version, not while looking for one
 */
export function describeUpdateError(err: unknown, downloading: boolean): string {
  const text = err instanceof Error ? err.message : String(err);
  const { code, statusCode } = (typeof err === 'object' && err !== null ? err : {}) as { code?: unknown; statusCode?: unknown };
  if (NETWORK.test(text)) return 'Няма връзка с интернет или страницата с изданията не е достъпна.';
  if (code === 'ERR_CHECKSUM_MISMATCH') return 'Изтегленият файл е повреден.';
  if (statusCode === 404 || (typeof code === 'string' && NOT_PUBLISHED.has(code)) || /\bstatus 404\b/.test(text)) {
    return downloading ? 'Файлът на новата версия липсва в изданието.' : 'В последното издание няма данни за обновяване.';
  }
  return text.split('\n')[0].slice(0, 200);
}
