// yq publishes its checksums in its own format: one `checksums` file where each line is
// "<file> <hash> <hash> ..." with about 30 algorithms, and a `checksums_hashes_order`
// file that names the algorithm of each column. This picks the SHA-256 of one file.
// Upstream does the same in its extract-checksum.sh.

export const YQ_CHECKSUMS_ASSET = "checksums";
export const YQ_HASHES_ORDER_ASSET = "checksums_hashes_order";

const lines = (text) =>
  String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

/**
 * @param {string} orderText contents of checksums_hashes_order
 * @param {string} checksumsText contents of checksums
 * @param {string} assetName release asset to look up, e.g. "yq_linux_amd64"
 * @returns {string} lowercase hex SHA-256
 */
export function parseYqSha256(orderText, checksumsText, assetName) {
  const order = lines(orderText);
  const column = order.indexOf("SHA-256");
  if (column < 0) {
    throw new Error(`yq ${YQ_HASHES_ORDER_ASSET} has no SHA-256 column`);
  }

  const row = lines(checksumsText)
    .map((line) => line.split(/\s+/))
    .find((fields) => fields[0] === assetName);
  if (!row) {
    throw new Error(`yq ${YQ_CHECKSUMS_ASSET} has no line for ${assetName}`);
  }
  // A line with a different number of hashes than the order lists would shift every
  // column, so the value at the SHA-256 position would belong to another algorithm.
  if (row.length !== order.length + 1) {
    throw new Error(
      `yq ${YQ_CHECKSUMS_ASSET} line for ${assetName} has ${row.length - 1} hashes, ${YQ_HASHES_ORDER_ASSET} lists ${order.length}`,
    );
  }

  const sha = row[column + 1].toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) {
    throw new Error(`yq SHA-256 for ${assetName} is not 64 hex characters`);
  }
  return sha;
}
