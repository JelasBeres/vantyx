//! Animated QR: a payload too large for one code is cut into frames "VX1/<i>/<n>/<CRC>/<BASE32>".
//! Everything is upper-case so a QR code can use its compact alphanumeric mode.
//! The scanner keeps frames in any order until it has all n, then checks the CRC of the whole payload.
use crate::{Error, Result};
use data_encoding::BASE32_NOPAD;

pub const CHUNK: usize = 480;

pub fn frames(payload: &[u8]) -> Vec<String> {
    let crc = crc32fast::hash(payload);
    let body = BASE32_NOPAD.encode(payload);
    let parts: Vec<&str> = body.as_bytes().chunks(CHUNK).map(|c| std::str::from_utf8(c).unwrap()).collect();
    let n = parts.len();
    parts.iter().enumerate().map(|(i, p)| format!("VX1/{}/{}/{:08X}/{}", i + 1, n, crc, p)).collect()
}

#[derive(Default)]
pub struct Joiner {
    n: usize,
    crc: u32,
    got: Vec<Option<String>>,
}

impl Joiner {
    /// Feed one scanned frame. Returns Some(payload) once every frame is in and the CRC matches.
    pub fn push(&mut self, frame: &str) -> Result<Option<Vec<u8>>> {
        let f: Vec<&str> = frame.trim().splitn(5, '/').collect();
        if f.len() != 5 || f[0] != "VX1" {
            return Err(Error::Input("not a Vantyx frame".into()));
        }
        let (i, n) = (f[1].parse::<usize>().map_err(|_| Error::Input("bad frame".into()))?, f[2].parse::<usize>().map_err(|_| Error::Input("bad frame".into()))?);
        let crc = u32::from_str_radix(f[3], 16).map_err(|_| Error::Input("bad frame".into()))?;
        if i == 0 || i > n {
            return Err(Error::Input("bad frame number".into()));
        }
        if self.n != n || self.crc != crc {
            *self = Joiner { n, crc, got: vec![None; n] };
        }
        self.got[i - 1] = Some(f[4].to_string());
        if self.got.iter().all(|g| g.is_some()) {
            let body: String = self.got.iter().map(|g| g.clone().unwrap()).collect();
            let data = BASE32_NOPAD.decode(body.as_bytes()).map_err(|_| Error::Input("frames do not decode".into()))?;
            if crc32fast::hash(&data) != self.crc {
                return Err(Error::Input("frames are from different payloads".into()));
            }
            return Ok(Some(data));
        }
        Ok(None)
    }

    pub fn progress(&self) -> (usize, usize) {
        (self.got.iter().filter(|g| g.is_some()).count(), self.n)
    }
}
