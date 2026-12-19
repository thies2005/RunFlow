/**
 * Standard Garmin FIT CRC-16 lookup table (16-element nibble table).
 */
const CRC_TABLE = [
    0x0000, 0xCC01, 0xD801, 0x1400, 0xF001, 0x3C00, 0x2800, 0xE401,
    0xA001, 0x6C00, 0x7800, 0xB401, 0x5000, 0x9C01, 0x8801, 0x4400,
];

export function updateFitCrc(crc: number, byte: number): number {
    let tmp = CRC_TABLE[crc & 0xF];
    crc = (crc >> 4) & 0x0FFF;
    crc = crc ^ tmp ^ CRC_TABLE[byte & 0xF];
    tmp = CRC_TABLE[crc & 0xF];
    crc = (crc >> 4) & 0x0FFF;
    crc = crc ^ tmp ^ CRC_TABLE[(byte >> 4) & 0xF];
    return crc & 0xFFFF;
}

export function computeFitCrc(bytes: Uint8Array, start = 0, end = bytes.length): number {
    let crc = 0;
    for (let i = start; i < end; i++) {
        crc = updateFitCrc(crc, bytes[i]);
    }
    return crc & 0xFFFF;
}
