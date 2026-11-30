//! Prints a label image through the Windows printer driver, one image dot per printer dot. Any scaling
//! would blur the bars, so a driver whose resolution or paper does not fit is refused up front.
//! Compiled only on Windows.

use super::bmp::Bmp;
use windows::core::{Error, PCWSTR};
use windows::Win32::Graphics::Gdi::{
    CreateDCW, DeleteDC, GetDeviceCaps, StretchDIBits, BITMAPINFO, DEVMODEW, DIB_RGB_COLORS,
    DM_ORIENTATION, DM_PAPERLENGTH, DM_PAPERSIZE, DM_PAPERWIDTH, HDC, LOGPIXELSX, LOGPIXELSY,
    PHYSICALHEIGHT, PHYSICALOFFSETX, PHYSICALOFFSETY, PHYSICALWIDTH, SRCCOPY,
};
use windows::Win32::Graphics::Printing::{
    ClosePrinter, DocumentPropertiesW, OpenPrinterW, PRINTER_HANDLE,
};
use windows::Win32::Storage::Xps::{AbortDoc, EndDoc, EndPage, StartDocW, StartPage, DOCINFOW};

const DM_OUT_BUFFER: u32 = 2;
const DM_IN_BUFFER: u32 = 8;
const IDOK: i32 = 1;
const PAPER_USER_DEFINED: i16 = 256;
const PORTRAIT: i16 = 1;
/// Some drivers report a 203dpi head as 200.
const DPI_TOLERANCE: i32 = 5;
const PAPER_TOLERANCE_DOTS: i32 = 16;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

struct Printer(PRINTER_HANDLE);

impl Drop for Printer {
    fn drop(&mut self) {
        // SAFETY: the handle came from a successful OpenPrinterW and is closed once.
        unsafe {
            let _ = ClosePrinter(self.0);
        }
    }
}

struct Device(HDC);

impl Drop for Device {
    fn drop(&mut self) {
        // SAFETY: the DC came from a successful CreateDCW and is deleted once.
        unsafe {
            let _ = DeleteDC(self.0);
        }
    }
}

/// A DEVMODE is variable-length (the driver appends private data). u64 storage keeps it aligned.
struct Devmode(Vec<u64>);

impl Devmode {
    fn as_ptr(&self) -> *const DEVMODEW {
        self.0.as_ptr().cast()
    }

    fn as_mut_ptr(&mut self) -> *mut DEVMODEW {
        self.0.as_mut_ptr().cast()
    }
}

fn tenths_of_mm(dots: i32, pixels_per_meter: i32) -> i16 {
    ((i64::from(dots) * 10_000 + i64::from(pixels_per_meter) / 2) / i64::from(pixels_per_meter))
        .clamp(1, i64::from(i16::MAX)) as i16
}

/// The printer's own settings with only the paper replaced. Nothing is saved back to the printer.
fn devmode_for(name: &str, page: &Bmp) -> Result<Devmode, String> {
    let name_w = wide(name);
    let mut handle = PRINTER_HANDLE::default();
    // SAFETY: `name_w` is NUL-terminated and outlives the call; `handle` is a valid out-param.
    unsafe { OpenPrinterW(PCWSTR(name_w.as_ptr()), &mut handle, None) }
        .map_err(|e| format!("cannot open printer '{name}': {e}"))?;
    let printer = Printer(handle);
    let failed = || {
        format!(
            "cannot open printer '{name}': DocumentProperties {}",
            Error::from_win32()
        )
    };

    // SAFETY: fMode 0 only asks for the buffer size.
    let size = unsafe {
        DocumentPropertiesW(None, printer.0, PCWSTR(name_w.as_ptr()), None, None, 0)
    };
    if size < std::mem::size_of::<DEVMODEW>() as i32 {
        return Err(failed());
    }
    let mut mode = Devmode(vec![0u64; (size as usize).div_ceil(8)]);
    // SAFETY: the buffer is at least as large as the driver asked for.
    let got = unsafe {
        DocumentPropertiesW(
            None,
            printer.0,
            PCWSTR(name_w.as_ptr()),
            Some(mode.as_mut_ptr()),
            None,
            DM_OUT_BUFFER,
        )
    };
    if got != IDOK {
        return Err(failed());
    }

    // SAFETY: the driver just filled this DEVMODE; printers use the paper half of the union.
    unsafe {
        let dm = &mut *mode.as_mut_ptr();
        dm.dmFields |= DM_ORIENTATION | DM_PAPERSIZE | DM_PAPERWIDTH | DM_PAPERLENGTH;
        let paper = &mut dm.Anonymous1.Anonymous1;
        paper.dmOrientation = PORTRAIT;
        paper.dmPaperSize = PAPER_USER_DEFINED;
        paper.dmPaperWidth = tenths_of_mm(page.width, page.pixels_per_meter);
        paper.dmPaperLength = tenths_of_mm(page.height, page.pixels_per_meter);
    }

    let mut merged = Devmode(vec![0u64; mode.0.len()]);
    // SAFETY: input is a DEVMODE from this driver, output is the same size.
    let got = unsafe {
        DocumentPropertiesW(
            None,
            printer.0,
            PCWSTR(name_w.as_ptr()),
            Some(merged.as_mut_ptr()),
            Some(mode.as_ptr()),
            DM_IN_BUFFER | DM_OUT_BUFFER,
        )
    };
    if got != IDOK {
        return Err(failed());
    }
    Ok(merged)
}

fn check_fits(dc: HDC, page: &Bmp) -> Result<(), String> {
    // SAFETY: `dc` is an open printer DC.
    let caps = |index| unsafe { GetDeviceCaps(Some(dc), index) };
    for dpi in [caps(LOGPIXELSX), caps(LOGPIXELSY)] {
        if (dpi - page.dpi).abs() > DPI_TOLERANCE {
            return Err(format!(
                "printer resolution mismatch: printer {dpi}dpi, label {}dpi",
                page.dpi
            ));
        }
    }
    let (w, h) = (caps(PHYSICALWIDTH), caps(PHYSICALHEIGHT));
    if w + PAPER_TOLERANCE_DOTS < page.width || h + PAPER_TOLERANCE_DOTS < page.height {
        return Err(format!(
            "printer paper too small: {w}x{h}, label {}x{}",
            page.width, page.height
        ));
    }
    Ok(())
}

fn print_page(dc: HDC, page: &Bmp) -> Result<(), String> {
    // BITMAPINFO must be aligned, the slice inside the BMP file is not.
    let mut info = vec![0u64; page.info.len().div_ceil(8)];
    // SAFETY: `info` holds at least `page.info.len()` bytes.
    unsafe {
        std::ptr::copy_nonoverlapping(
            page.info.as_ptr(),
            info.as_mut_ptr().cast::<u8>(),
            page.info.len(),
        );
    }
    // SAFETY: `dc` is inside a started document; `bmp::parse` checked `bits` covers width × height.
    unsafe {
        if StartPage(dc) <= 0 {
            return Err(format!("StartPage failed: {}", Error::from_win32()));
        }
        let left = GetDeviceCaps(Some(dc), PHYSICALOFFSETX);
        let top = GetDeviceCaps(Some(dc), PHYSICALOFFSETY);
        let lines = StretchDIBits(
            dc,
            -left,
            -top,
            page.width,
            page.height,
            0,
            0,
            page.width,
            page.height,
            Some(page.bits.as_ptr().cast()),
            info.as_ptr().cast::<BITMAPINFO>(),
            DIB_RGB_COLORS,
            SRCCOPY,
        );
        if lines <= 0 {
            return Err(format!("StretchDIBits failed: {}", Error::from_win32()));
        }
        if EndPage(dc) <= 0 {
            return Err(format!("EndPage failed: {}", Error::from_win32()));
        }
    }
    Ok(())
}

pub fn print(name: &str, pages: &[Bmp]) -> Result<(), String> {
    let first = pages.first().ok_or("nothing to print")?;
    let mode = devmode_for(name, first)?;

    let driver = wide("WINSPOOL");
    let device = wide(name);
    // SAFETY: strings are NUL-terminated and `mode` is a DEVMODE from this printer's driver.
    let dc = unsafe {
        CreateDCW(
            PCWSTR(driver.as_ptr()),
            PCWSTR(device.as_ptr()),
            PCWSTR::null(),
            Some(mode.as_ptr()),
        )
    };
    if dc.is_invalid() {
        return Err(format!(
            "cannot open printer '{name}': CreateDC {}",
            Error::from_win32()
        ));
    }
    let device = Device(dc);
    check_fits(device.0, first)?;

    let doc_name = wide("almondwms-label");
    let doc = DOCINFOW {
        cbSize: std::mem::size_of::<DOCINFOW>() as i32,
        lpszDocName: PCWSTR(doc_name.as_ptr()),
        ..Default::default()
    };
    // SAFETY: `doc`'s strings are NUL-terminated and outlive the call.
    if unsafe { StartDocW(device.0, &doc) } <= 0 {
        return Err(format!("StartDoc failed: {}", Error::from_win32()));
    }

    if let Err(error) = pages
        .iter()
        .try_for_each(|page| print_page(device.0, page))
    {
        // SAFETY: discards the document started above.
        unsafe {
            let _ = AbortDoc(device.0);
        }
        return Err(error);
    }
    // SAFETY: the document was started on this DC.
    if unsafe { EndDoc(device.0) } <= 0 {
        return Err(format!("EndDoc failed: {}", Error::from_win32()));
    }
    Ok(())
}
