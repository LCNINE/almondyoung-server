//! Checks the 1-bit BMP that core renders for driver printing. GDI reads raw pointers into these
//! bytes, so every length is verified here before anything reaches it.

const FILE_HEADER: usize = 14;
const INFO_HEADER: usize = 40;
const PALETTE: usize = 8;
const PIXELS: usize = FILE_HEADER + INFO_HEADER + PALETTE;
/// Far above any waybill; keeps the size arithmetic and the paper size well inside range.
const MAX_DOTS: i32 = 8192;

#[derive(Debug, PartialEq)]
pub struct Bmp<'a> {
    pub width: i32,
    pub height: i32,
    pub dpi: i32,
    pub pixels_per_meter: i32,
    /// BITMAPINFOHEADER followed by the two-entry palette.
    pub info: &'a [u8],
    pub bits: &'a [u8],
}

fn bad(reason: &str) -> String {
    format!("bad label image: {reason}")
}

fn u16_at(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([data[at], data[at + 1]])
}

fn u32_at(data: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([data[at], data[at + 1], data[at + 2], data[at + 3]])
}

fn i32_at(data: &[u8], at: usize) -> i32 {
    u32_at(data, at) as i32
}

pub fn parse(data: &[u8]) -> Result<Bmp<'_>, String> {
    if data.len() < PIXELS {
        return Err(bad("too short"));
    }
    if &data[..2] != b"BM" {
        return Err(bad("not a BMP"));
    }
    if u32_at(data, 10) as usize != PIXELS || u32_at(data, 14) as usize != INFO_HEADER {
        return Err(bad("unexpected header"));
    }
    if u16_at(data, 26) != 1 || u16_at(data, 28) != 1 || u32_at(data, 30) != 0 {
        return Err(bad("not a plain 1-bit image"));
    }
    if u32_at(data, 46) != 2 {
        return Err(bad("unexpected palette"));
    }

    let (width, height) = (i32_at(data, 18), i32_at(data, 22));
    if !(1..=MAX_DOTS).contains(&width) || !(1..=MAX_DOTS).contains(&height) {
        return Err(bad("unexpected size"));
    }
    let row = (width as usize).div_ceil(32) * 4;
    if data.len() != PIXELS + row * height as usize {
        return Err(bad("pixel data length mismatch"));
    }

    let per_meter = i32_at(data, 38);
    if !(1000..=100_000).contains(&per_meter) || per_meter != i32_at(data, 42) {
        return Err(bad("unexpected resolution"));
    }

    Ok(Bmp {
        width,
        height,
        dpi: (f64::from(per_meter) * 0.0254).round() as i32,
        pixels_per_meter: per_meter,
        info: &data[FILE_HEADER..PIXELS],
        bits: &data[PIXELS..],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(width: i32, height: i32) -> Vec<u8> {
        let row = (width as usize).div_ceil(32) * 4;
        let mut out = vec![0u8; PIXELS + row * height as usize];
        out[..2].copy_from_slice(b"BM");
        let mut put = |at: usize, v: u32| out[at..at + 4].copy_from_slice(&v.to_le_bytes());
        put(10, PIXELS as u32);
        put(14, INFO_HEADER as u32);
        put(18, width as u32);
        put(22, height as u32);
        put(26, 1 | (1 << 16));
        put(38, 8000);
        put(42, 8000);
        put(46, 2);
        out
    }

    fn with(at: usize, v: u32) -> Vec<u8> {
        let mut out = sample(800, 984);
        out[at..at + 4].copy_from_slice(&v.to_le_bytes());
        out
    }

    #[test]
    fn reads_size_resolution_and_slices() {
        let data = sample(2, 1);
        let bmp = parse(&data).unwrap();
        assert_eq!((bmp.width, bmp.height, bmp.dpi), (2, 1, 203));
        assert_eq!((bmp.info.len(), bmp.bits.len()), (48, 4));
    }

    #[test]
    fn rejects_images_gdi_could_misread() {
        let cases = [
            with(0, 0),                     // not BM
            with(10, 54),                   // pixels elsewhere
            with(14, 124),                  // other header
            with(26, 1 | (24 << 16)),       // 24-bit
            with(30, 1),                    // compressed
            with(46, 0),                    // palette size
            with(18, 0),                    // no width
            with(18, i32::MAX as u32),      // overflowing width
            with(22, 0),                    // no height
            with(22, (-984i32) as u32),     // top-down
            with(22, 985),                  // promises more rows than it has
            with(38, 0),                    // no resolution
            with(42, 11811),                // uneven resolution
        ];
        for (i, data) in cases.iter().enumerate() {
            let error = parse(data).expect_err(&format!("case {i}"));
            assert!(error.starts_with("bad label image: "), "case {i}: {error}");
        }
    }

    #[test]
    fn rejects_every_truncation() {
        let data = sample(40, 3);
        for n in 0..data.len() {
            assert!(parse(&data[..n]).is_err(), "length {n}");
        }
        let mut longer = data.clone();
        longer.push(0);
        assert!(parse(&longer).is_err());
    }
}
