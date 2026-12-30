//! Port of novaparse resource_parsers/reader.ts: a sequential big-endian
//! reader whose past-the-end reads return the given fallback (and move the
//! cursor to the end).

use resource_fork::decode_macroman;

pub struct Reader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Reader { data, pos: 0 }
    }
    pub fn remaining(&self) -> usize {
        self.data.len() - self.pos
    }
    fn advance(&mut self, n: usize) -> Option<usize> {
        if self.remaining() < n {
            self.pos = self.data.len();
            return None;
        }
        let at = self.pos;
        self.pos += n;
        Some(at)
    }
    pub fn int8(&mut self, fallback: i32) -> i32 {
        match self.advance(1) {
            Some(at) => self.data[at] as i8 as i32,
            None => fallback,
        }
    }
    pub fn uint8(&mut self, fallback: i32) -> i32 {
        match self.advance(1) {
            Some(at) => self.data[at] as i32,
            None => fallback,
        }
    }
    pub fn int16(&mut self, fallback: i32) -> i32 {
        match self.advance(2) {
            Some(at) => i16::from_be_bytes([self.data[at], self.data[at + 1]]) as i32,
            None => fallback,
        }
    }
    pub fn uint16(&mut self, fallback: i32) -> i32 {
        match self.advance(2) {
            Some(at) => u16::from_be_bytes([self.data[at], self.data[at + 1]]) as i32,
            None => fallback,
        }
    }
    pub fn int32(&mut self, fallback: i64) -> i64 {
        match self.advance(4) {
            Some(at) => i32::from_be_bytes(self.data[at..at + 4].try_into().unwrap()) as i64,
            None => fallback,
        }
    }
    pub fn uint32(&mut self, fallback: i64) -> i64 {
        match self.advance(4) {
            Some(at) => u32::from_be_bytes(self.data[at..at + 4].try_into().unwrap()) as i64,
            None => fallback,
        }
    }
    pub fn uint64(&mut self, fallback: u64) -> u64 {
        match self.advance(8) {
            Some(at) => u64::from_be_bytes(self.data[at..at + 8].try_into().unwrap()),
            None => fallback,
        }
    }
    /// Fixed-size null-terminated MacRoman string field.
    pub fn string(&mut self, byte_length: usize) -> String {
        match self.advance(byte_length) {
            None => String::new(),
            Some(at) => {
                let field = &self.data[at..at + byte_length];
                let end = field.iter().position(|&b| b == 0).unwrap_or(byte_length);
                decode_macroman(&field[..end])
            }
        }
    }
    /// A Pascal string (TMPL PSTR): a length byte, then that many bytes
    /// (clamped to what remains).
    pub fn pstring(&mut self) -> String {
        match self.advance(1) {
            None => String::new(),
            Some(at) => {
                let len = (self.data[at] as usize).min(self.remaining());
                let at = self.advance(len).unwrap();
                decode_macroman(&self.data[at..at + len])
            }
        }
    }
    pub fn skip(&mut self, n: usize) -> &mut Self {
        self.advance(n);
        self
    }
}
