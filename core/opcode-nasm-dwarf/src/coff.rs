//! Minimal COFF object reader/writer (x64 and x86), enough to append
//! sections, relocations and section symbols and write the object back.

use std::fmt;

pub const MACHINE_AMD64: u16 = 0x8664;
pub const MACHINE_I386: u16 = 0x014c;

pub const SCN_CNT_UNINITIALIZED_DATA: u32 = 0x0000_0080;
pub const SCN_LNK_REMOVE: u32 = 0x0000_0800;
pub const SCN_LNK_NRELOC_OVFL: u32 = 0x0100_0000;
/// What GNU as uses for `.debug_*` in PE objects: initialized data,
/// discardable, readable, 1-byte alignment.
pub const SCN_DEBUG: u32 = 0x4210_0040;

pub const SYM_CLASS_STATIC: u8 = 3;

#[derive(Debug)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

fn err<T>(msg: impl Into<String>) -> Result<T, Error> {
    Err(Error(msg.into()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Reloc {
    pub offset: u32,
    pub symbol: u32,
    pub kind: u16,
}

#[derive(Debug, Clone)]
pub struct Section {
    pub name: String,
    pub virtual_size: u32,
    pub virtual_address: u32,
    /// `None` for uninitialized data (`.bss`): only `size` matters.
    pub data: Option<Vec<u8>>,
    pub size: u32,
    pub relocs: Vec<Reloc>,
    pub characteristics: u32,
}

/// A symbol table record: 18 bytes, followed by its auxiliary records.
#[derive(Debug, Clone)]
pub struct Symbol {
    pub record: [u8; 18],
    pub aux: Vec<[u8; 18]>,
}

impl Symbol {
    pub fn value(&self) -> u32 {
        u32::from_le_bytes(self.record[8..12].try_into().expect("4 bytes"))
    }
    pub fn section_number(&self) -> i16 {
        i16::from_le_bytes(self.record[12..14].try_into().expect("2 bytes"))
    }
    pub fn storage_class(&self) -> u8 {
        self.record[16]
    }
}

#[derive(Debug, Clone)]
pub struct Coff {
    pub machine: u16,
    pub timestamp: u32,
    pub characteristics: u16,
    pub sections: Vec<Section>,
    pub symbols: Vec<Symbol>,
    /// String table contents after the 4-byte size field.
    pub strings: Vec<u8>,
}

fn u16_at(b: &[u8], o: usize) -> Result<u16, Error> {
    b.get(o..o + 2)
        .map(|s| u16::from_le_bytes([s[0], s[1]]))
        .ok_or_else(|| Error(format!("truncated object at {o:#x}")))
}

fn u32_at(b: &[u8], o: usize) -> Result<u32, Error> {
    b.get(o..o + 4)
        .map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
        .ok_or_else(|| Error(format!("truncated object at {o:#x}")))
}

impl Coff {
    pub fn parse(b: &[u8]) -> Result<Self, Error> {
        let machine = u16_at(b, 0)?;
        if machine != MACHINE_AMD64 && machine != MACHINE_I386 {
            return err(format!(
                "not an x64 or x86 COFF object (machine {machine:#06x}; big objects are not supported)"
            ));
        }
        let nsect = u16_at(b, 2)? as usize;
        let timestamp = u32_at(b, 4)?;
        let symtab = u32_at(b, 8)? as usize;
        let nsyms = u32_at(b, 12)? as usize;
        let opt = u16_at(b, 16)? as usize;
        let characteristics = u16_at(b, 18)?;
        let strtab_at = symtab + nsyms * 18;
        let strings = if symtab == 0 {
            vec![]
        } else {
            let size = u32_at(b, strtab_at)? as usize;
            b.get(strtab_at + 4..strtab_at + size.max(4))
                .ok_or_else(|| Error("truncated string table".into()))?
                .to_vec()
        };
        let string_at = |off: usize| -> Result<String, Error> {
            let off = off
                .checked_sub(4)
                .ok_or_else(|| Error("bad string offset".into()))?;
            let s = strings
                .get(off..)
                .ok_or_else(|| Error("bad string offset".into()))?;
            let end = s.iter().position(|&c| c == 0).unwrap_or(s.len());
            Ok(String::from_utf8_lossy(&s[..end]).into_owned())
        };
        let mut sections = Vec::with_capacity(nsect);
        for i in 0..nsect {
            let h = 20 + opt + i * 40;
            let raw_name = b
                .get(h..h + 8)
                .ok_or_else(|| Error("truncated section table".into()))?;
            let short = String::from_utf8_lossy(
                &raw_name[..raw_name.iter().position(|&c| c == 0).unwrap_or(8)],
            )
            .into_owned();
            let name = match short.strip_prefix('/') {
                Some(n) => string_at(
                    n.parse()
                        .map_err(|_| Error(format!("bad section name {short}")))?,
                )?,
                None => short,
            };
            let virtual_size = u32_at(b, h + 8)?;
            let virtual_address = u32_at(b, h + 12)?;
            let size = u32_at(b, h + 16)?;
            let raw_ptr = u32_at(b, h + 20)? as usize;
            let reloc_ptr = u32_at(b, h + 24)? as usize;
            let nrelocs = u16_at(b, h + 32)? as usize;
            let characteristics = u32_at(b, h + 36)?;
            if characteristics & SCN_LNK_NRELOC_OVFL != 0 {
                return err(format!("section {name} has more than 65535 relocations"));
            }
            let data = if characteristics & SCN_CNT_UNINITIALIZED_DATA != 0 || raw_ptr == 0 {
                None
            } else {
                Some(
                    b.get(raw_ptr..raw_ptr + size as usize)
                        .ok_or_else(|| Error(format!("truncated data of {name}")))?
                        .to_vec(),
                )
            };
            let mut relocs = Vec::with_capacity(nrelocs);
            for r in 0..nrelocs {
                let o = reloc_ptr + r * 10;
                relocs.push(Reloc {
                    offset: u32_at(b, o)?,
                    symbol: u32_at(b, o + 4)?,
                    kind: u16_at(b, o + 8)?,
                });
            }
            sections.push(Section {
                name,
                virtual_size,
                virtual_address,
                data,
                size,
                relocs,
                characteristics,
            });
        }
        let mut symbols = Vec::new();
        let mut i = 0;
        while i < nsyms {
            let o = symtab + i * 18;
            let record: [u8; 18] = b
                .get(o..o + 18)
                .ok_or_else(|| Error("truncated symbol table".into()))?
                .try_into()
                .expect("18 bytes");
            let naux = record[17] as usize;
            let mut aux = Vec::with_capacity(naux);
            for a in 1..=naux {
                let ao = o + a * 18;
                aux.push(
                    b.get(ao..ao + 18)
                        .ok_or_else(|| Error("truncated symbol table".into()))?
                        .try_into()
                        .expect("18 bytes"),
                );
            }
            symbols.push(Symbol { record, aux });
            i += 1 + naux;
        }
        Ok(Self {
            machine,
            timestamp,
            characteristics,
            sections,
            symbols,
            strings,
        })
    }

    /// Symbol by its symbol-table index (which counts auxiliary records).
    pub fn symbol_at(&self, index: u32) -> Option<&Symbol> {
        let mut i = 0u32;
        for s in &self.symbols {
            if i == index {
                return Some(s);
            }
            i += 1 + s.aux.len() as u32;
        }
        None
    }

    /// Symbols with their symbol-table indices.
    pub fn indexed_symbols(&self) -> impl Iterator<Item = (u32, &Symbol)> {
        let mut i = 0u32;
        self.symbols.iter().map(move |s| {
            let index = i;
            i += 1 + s.aux.len() as u32;
            (index, s)
        })
    }

    pub fn symbol_name(&self, s: &Symbol) -> String {
        let r = &s.record;
        if r[0..4] == [0, 0, 0, 0] {
            let off = u32::from_le_bytes(r[4..8].try_into().expect("4 bytes")) as usize;
            let bytes = off
                .checked_sub(4)
                .and_then(|o| self.strings.get(o..))
                .unwrap_or(&[]);
            let end = bytes.iter().position(|&c| c == 0).unwrap_or(bytes.len());
            String::from_utf8_lossy(&bytes[..end]).into_owned()
        } else {
            let end = r[..8].iter().position(|&c| c == 0).unwrap_or(8);
            String::from_utf8_lossy(&r[..end]).into_owned()
        }
    }

    pub fn symbol_count(&self) -> u32 {
        self.symbols.iter().map(|s| 1 + s.aux.len() as u32).sum()
    }

    pub fn section(&self, name: &str) -> Option<&Section> {
        self.sections.iter().find(|s| s.name == name)
    }

    fn add_string(&mut self, s: &str) -> u32 {
        let off = self.strings.len() as u32 + 4;
        self.strings.extend_from_slice(s.as_bytes());
        self.strings.push(0);
        off
    }

    /// Append a section with a static section symbol; returns the symbol's index.
    pub fn add_section(
        &mut self,
        name: &str,
        data: Vec<u8>,
        relocs: Vec<Reloc>,
        characteristics: u32,
    ) -> u32 {
        self.sections.push(Section {
            name: name.to_string(),
            virtual_size: 0,
            virtual_address: 0,
            size: data.len() as u32,
            data: Some(data),
            relocs,
            characteristics,
        });
        let number = self.sections.len() as u16;
        let index = self.symbol_count();
        let mut record = [0u8; 18];
        if name.len() <= 8 {
            record[..name.len()].copy_from_slice(name.as_bytes());
        } else {
            let off = self.add_string(name);
            record[4..8].copy_from_slice(&off.to_le_bytes());
        }
        record[12..14].copy_from_slice(&(number as i16).to_le_bytes());
        record[16] = SYM_CLASS_STATIC;
        record[17] = 1;
        let mut aux = [0u8; 18];
        let s = self.sections.last().expect("just pushed");
        aux[0..4].copy_from_slice(&s.size.to_le_bytes());
        aux[4..6].copy_from_slice(&(s.relocs.len() as u16).to_le_bytes());
        aux[12..14].copy_from_slice(&number.to_le_bytes());
        self.symbols.push(Symbol {
            record,
            aux: vec![aux],
        });
        index
    }

    /// Serialize: headers, then each section's data and relocations, then
    /// the symbol and string tables.
    pub fn write(&self) -> Result<Vec<u8>, Error> {
        let mut strings = self.strings.clone();
        let mut names: Vec<[u8; 8]> = Vec::new();
        for s in &self.sections {
            let mut n = [0u8; 8];
            if s.name.len() <= 8 {
                n[..s.name.len()].copy_from_slice(s.name.as_bytes());
            } else {
                // Reuse the string if present, else append it.
                let needle: Vec<u8> = s.name.bytes().chain([0]).collect();
                let off = match strings
                    .windows(needle.len())
                    .position(|w| w == needle.as_slice())
                {
                    Some(p) => p + 4,
                    None => {
                        let p = strings.len() + 4;
                        strings.extend_from_slice(&needle);
                        p
                    }
                };
                let tag = format!("/{off}");
                if tag.len() > 8 {
                    return err("string table too large for a section name");
                }
                n[..tag.len()].copy_from_slice(tag.as_bytes());
            }
            names.push(n);
        }
        let headers = 20 + self.sections.len() * 40;
        let mut out = vec![0u8; headers];
        let mut table = Vec::with_capacity(self.sections.len() * 40);
        for (s, name) in self.sections.iter().zip(&names) {
            if s.relocs.len() > 0xFFFF {
                return err(format!("too many relocations in {}", s.name));
            }
            let raw_ptr = match &s.data {
                Some(d) if !d.is_empty() => {
                    let p = out.len() as u32;
                    out.extend_from_slice(d);
                    p
                }
                _ => 0,
            };
            let reloc_ptr = if s.relocs.is_empty() {
                0
            } else {
                let p = out.len() as u32;
                for r in &s.relocs {
                    out.extend_from_slice(&r.offset.to_le_bytes());
                    out.extend_from_slice(&r.symbol.to_le_bytes());
                    out.extend_from_slice(&r.kind.to_le_bytes());
                }
                p
            };
            table.extend_from_slice(name);
            table.extend_from_slice(&s.virtual_size.to_le_bytes());
            table.extend_from_slice(&s.virtual_address.to_le_bytes());
            table.extend_from_slice(
                &s.data
                    .as_ref()
                    .map(|d| d.len() as u32)
                    .unwrap_or(s.size)
                    .to_le_bytes(),
            );
            table.extend_from_slice(&raw_ptr.to_le_bytes());
            table.extend_from_slice(&reloc_ptr.to_le_bytes());
            table.extend_from_slice(&0u32.to_le_bytes()); // line numbers (unused)
            table.extend_from_slice(&(s.relocs.len() as u16).to_le_bytes());
            table.extend_from_slice(&0u16.to_le_bytes());
            table.extend_from_slice(&s.characteristics.to_le_bytes());
        }
        let symtab = out.len() as u32;
        for s in &self.symbols {
            out.extend_from_slice(&s.record);
            for a in &s.aux {
                out.extend_from_slice(a);
            }
        }
        out.extend_from_slice(&(strings.len() as u32 + 4).to_le_bytes());
        out.extend_from_slice(&strings);
        out[0..2].copy_from_slice(&self.machine.to_le_bytes());
        out[2..4].copy_from_slice(&(self.sections.len() as u16).to_le_bytes());
        out[4..8].copy_from_slice(&self.timestamp.to_le_bytes());
        out[8..12].copy_from_slice(&symtab.to_le_bytes());
        out[12..16].copy_from_slice(&self.symbol_count().to_le_bytes());
        out[16..18].copy_from_slice(&0u16.to_le_bytes());
        out[18..20].copy_from_slice(&self.characteristics.to_le_bytes());
        out[20..headers].copy_from_slice(&table);
        Ok(out)
    }
}
