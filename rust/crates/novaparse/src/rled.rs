//! The pixel decode of rled_resource.ts (`RledResource.frames`), as far as
//! the collision hulls need it: which pixels of each frame are opaque.
//!
//! The TS decoder writes RGBA pixels; every pixel it writes gets alpha
//! 0xFF (`mapSetColor`), and the hull tracer's mask (`pngMask`) is
//! exactly "alpha === 255". So a frame's mask is the set of pixels the
//! decoder wrote, and the colour channels are not computed here.
//!
//! Ported as the TS behaves, including its edge cases:
//! - writes land in a `Uint8Array(w * h * 4)` at the byte offset
//!   `(currentLine * w + col) << 2` (int32 arithmetic): a column past the
//!   row's end spills into the next row, and an offset outside the array
//!   (negative, e.g. pixel data before the first LineStart, or past the
//!   end) is dropped, as typed-array stores out of range are;
//! - any read past the end of the data throws (DataView RangeError), as
//!   does a frame with more lines than the image, and the colour-depth
//!   check (`bitsPerPixel`, only read by a transparent run);
//! - unknown opcodes are skipped (the TS switch has no default).

/// One frame's opacity mask (`pngMask` of the decoded frame).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mask {
    pub width: usize,
    pub height: usize,
    /// Row-major, 1 = opaque.
    pub filled: Vec<u8>,
}

impl Mask {
    pub fn blank(width: usize, height: usize) -> Mask {
        Mask { width, height, filled: vec![0; width * height] }
    }

    /// `isFilled(x, y)`: out of range is empty.
    #[inline]
    pub fn is_filled(&self, x: i64, y: i64) -> bool {
        x >= 0 && (x as usize) < self.width && y >= 0 && (y as usize) < self.height
            && self.filled[y as usize * self.width + x as usize] == 1
    }
}

const RANGE_ERROR: &str = "RangeError: Offset is outside the bounds of the DataView";

fn u16_at(d: &[u8], p: usize) -> Result<u32, String> {
    if p + 2 > d.len() {
        return Err(RANGE_ERROR.into());
    }
    Ok(u16::from_be_bytes([d[p], d[p + 1]]) as u32)
}

fn u32_at(d: &[u8], p: usize) -> Result<u32, String> {
    if p + 4 > d.len() {
        return Err(RANGE_ERROR.into());
    }
    Ok(u32::from_be_bytes([d[p], d[p + 1], d[p + 2], d[p + 3]]))
}

/// `mapSetColor(frames[currentFrame], offset, _)` as far as the mask sees
/// it: the pixel at byte `offset` becomes opaque, if it is in the array.
#[inline]
fn set_pixel(m: &mut Mask, offset: i32) {
    if offset >= 0 {
        let p = (offset as usize) >> 2;
        if p < m.filled.len() {
            m.filled[p] = 1;
        }
    }
}

/// `(currentLine * width + col) << 2` with JS number then int32 semantics.
#[inline]
fn byte_offset(current_line: i64, width: i64, col: i64) -> i32 {
    // The operands are integers far below 2^53, so the JS number sum is
    // exact; ToInt32 of an integer is its low 32 bits.
    ((current_line * width + col) as i32).wrapping_shl(2)
}

/// What a sheet may ask for: its frames' pixels and those its runs write are
/// numbers in the data, a few bytes for up to 4 GB. (The TS allocates whatever
/// the numbers say.)
const MAX_FRAME_PIXELS: usize = 1 << 22;
const MAX_SHEET_PIXELS: usize = 1 << 27;
const MAX_FRAMES: usize = 4096;

/// `RledResource.frames`, reduced to each frame's opacity mask.
pub fn decode_masks(data: &[u8]) -> Result<Vec<Mask>, String> {
    // The constructor read the size (the resource exists, so it has 4 bytes).
    let w = u16_at(data, 0)? as usize;
    let h = u16_at(data, 2)? as usize;
    let n_frames = u16_at(data, 8)? as usize;
    if w.saturating_mul(h) > MAX_FRAME_PIXELS || n_frames > MAX_FRAMES {
        return Err(format!("unsupported: {} frames of {} x {} pixels", n_frames, w, h));
    }
    let mut pixels = 0;
    let mut draw = |n: usize| {
        pixels += n;
        if pixels > MAX_SHEET_PIXELS { Err(format!("unsupported: over {} pixels in a sheet", MAX_SHEET_PIXELS)) } else { Ok(()) }
    };
    draw(w * h)?;
    let mut frames: Vec<Mask> = vec![Mask::blank(w, h)];

    let mut pointer: usize = 16;
    let mut row_start: usize = 0;
    let mut current_line: i64 = -1;
    let mut col: i64 = 0;
    let mut current_frame: usize = 0;

    loop {
        let mut position = pointer;
        // Realign to a 4-byte boundary relative to the start of the row.
        if row_start != 0 && ((position.wrapping_sub(row_start)) & 0x03) != 0 {
            position += 4 - ((position.wrapping_sub(row_start)) & 0x03);
            pointer = position;
        }

        let word = u32_at(data, pointer)?;
        pointer += 4;
        // `(count & 0xFF000000) >> 24` on int32: negative for a high bit set.
        let opcode = ((word as i32) & (0xFF00_0000u32 as i32)) >> 24;
        let count = (word & 0x00FF_FFFF) as i64;

        match opcode {
            0 => {
                // EndOfFrame
                if current_line > h as i64 - 1 {
                    return Err(format!("wrong number of lines in frame!:{}≠{}", current_line, h as i64 - 1));
                }
                current_frame += 1;
                if current_frame >= n_frames {
                    break;
                }
                current_line = -1;
                if frames.len() <= current_frame {
                    frames.resize(current_frame + 1, Mask::blank(0, 0));
                }
                draw(w * h)?;
                frames[current_frame] = Mask::blank(w, h);
            }
            1 => {
                // LineStart
                current_line += 1;
                col = 0;
                row_start = pointer;
            }
            2 => {
                // PixelData
                let mut i = 0;
                while i < count {
                    u16_at(data, pointer)?;
                    pointer += 2;
                    let offset = byte_offset(current_line, w as i64, col);
                    set_pixel(&mut frames[current_frame], offset);
                    col += 1;
                    i += 2;
                }
                if count & 0x03 != 0 {
                    pointer += (4 - (count & 0x03)) as usize;
                }
            }
            3 => {
                // TransparentRun; bitsPerPixel throws unless 16 bits deep.
                let depth = u16_at(data, 4)?;
                if depth != 16 {
                    return Err(format!("Only color depth of 16 bits / pixel supported but got {}", depth));
                }
                col += count >> ((16 >> 3) - 1);
            }
            4 => {
                // PixelRun
                u32_at(data, pointer)?;
                pointer += 4;
                draw(count as usize / 2)?;
                let mut i = 0;
                while i < count {
                    let offset = byte_offset(current_line, w as i64, col);
                    set_pixel(&mut frames[current_frame], offset);
                    col += 1;
                    if i + 2 < count {
                        let offset = byte_offset(current_line, w as i64, col);
                        set_pixel(&mut frames[current_frame], offset);
                        col += 1;
                    }
                    i += 4;
                }
            }
            _ => {}
        }
    }
    Ok(frames)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An rlëD: w x h, 16 bits deep, `frames` frames, then the opcodes.
    fn rled(w: u16, h: u16, frames: u16, ops: &[u32]) -> Vec<u8> {
        let mut d = Vec::new();
        d.extend(w.to_be_bytes());
        d.extend(h.to_be_bytes());
        d.extend(16u16.to_be_bytes());
        d.extend(0u16.to_be_bytes());
        d.extend(frames.to_be_bytes());
        d.extend([0u8; 6]);
        for op in ops {
            d.extend(op.to_be_bytes());
        }
        d
    }
    const LINE: u32 = 0x0100_0000;
    const END: u32 = 0;
    fn pixels(n_bytes: u32) -> u32 {
        0x0200_0000 | n_bytes
    }
    fn skip(n_bytes: u32) -> u32 {
        0x0300_0000 | n_bytes
    }
    fn run(n_bytes: u32) -> u32 {
        0x0400_0000 | n_bytes
    }
    fn rows(m: &Mask) -> Vec<String> {
        m.filled.chunks(m.width).map(|r| r.iter().map(|&b| if b == 1 { '#' } else { '.' }).collect()).collect()
    }

    #[test]
    fn a_few_bytes_do_not_ask_for_gigabytes() {
        assert!(decode_masks(&rled(u16::MAX, u16::MAX, 1, &[END])).unwrap_err().contains("65535 x 65535"));
        assert!(decode_masks(&rled(1, 1, u16::MAX, &[END])).unwrap_err().contains("65535 frames"));
        let many = vec![run(0x00FF_FFFF), 0].repeat(40);
        assert!(decode_masks(&rled(1, 1, 1, &many)).unwrap_err().contains("pixels in a sheet"));
        assert!(decode_masks(&rled(2048, 2048, 99, &[END; 99])).unwrap_err().contains("pixels in a sheet"));
        assert_eq!(decode_masks(&rled(2048, 2048, 3, &[END; 3])).unwrap().len(), 3);
    }

    #[test]
    fn opcodes() {
        // Row 0: skip 1, two pixels (4 bytes); row 1: a run of 3 pixels
        // (6 bytes: high, low, high); frame 2: one pixel on its row 0.
        let d = rled(4, 2, 2, &[LINE, skip(2), pixels(4), 0, LINE, run(6), 0, END, LINE, pixels(2), 0, END]);
        let f = decode_masks(&d).unwrap();
        assert_eq!(f.len(), 2);
        assert_eq!(rows(&f[0]), [".##.", "###."]);
        assert_eq!(rows(&f[1]), ["#...", "...."]);
    }

    #[test]
    fn spills_and_drops_like_a_typed_array() {
        // Pixel data before any LineStart writes at a negative offset
        // (dropped); a column past the row's end spills into the next row;
        // past the last pixel is dropped. An odd byte count realigns.
        let d = rled(2, 2, 1, &[pixels(2), 0, LINE, skip(2), pixels(6), 0, LINE, skip(2), pixels(4), 0, END]);
        let f = decode_masks(&d).unwrap();
        assert_eq!(rows(&f[0]), [".#", "##"]);
        // Odd count: 3 bytes = 2 pixels read (4 bytes), then 1 byte of realign.
        let mut d = rled(4, 1, 1, &[LINE, pixels(3)]);
        d.extend([0, 0, 0, 0, 0]);
        d.extend([0, 0, 0]);
        d.extend(END.to_be_bytes());
        assert_eq!(rows(&decode_masks(&d).unwrap()[0]), ["##.."]);
    }

    #[test]
    fn early_end_unknown_opcode_and_errors() {
        // A frame may end before its last line; unknown opcodes are skipped.
        let f = decode_masks(&rled(2, 3, 1, &[LINE, 0x0700_0000, pixels(2), 0, END])).unwrap();
        assert_eq!(rows(&f[0]), ["#.", "..", ".."]);
        // Too many lines, a read past the end, a depth other than 16 at a
        // transparent run.
        assert!(decode_masks(&rled(1, 1, 1, &[LINE, LINE, END])).is_err());
        assert!(decode_masks(&rled(1, 1, 1, &[LINE])).is_err());
        let mut d = rled(2, 1, 1, &[LINE, skip(2), END]);
        d[5] = 8;
        assert!(decode_masks(&d).is_err());
        d[5] = 16;
        assert!(decode_masks(&d).is_ok());
    }
}
