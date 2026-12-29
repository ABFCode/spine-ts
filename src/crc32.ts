let tables: Uint32Array[] | undefined
/** The checksum of zip files, four bytes at a time. */
export function crc32(data: Uint8Array): number {
  if (!tables) {
    tables = [Uint32Array.from({ length: 256 }, (_, n) => {
      for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1
      return n
    })]
    for (let k = 1; k < 4; k++) tables.push(tables[k - 1].map((n) => tables![0][n & 255] ^ (n >>> 8)))
  }
  const [one, two, three, four] = tables
  let crc = -1
  let i = 0
  for (const end = data.length - 3; i < end; i += 4) {
    crc ^= data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24)
    crc = four[crc & 255] ^ three[(crc >>> 8) & 255] ^ two[(crc >>> 16) & 255] ^ one[crc >>> 24]
  }
  for (; i < data.length; i++) crc = one[(crc ^ data[i]) & 255] ^ (crc >>> 8)
  return ~crc >>> 0
}
