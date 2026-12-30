// Marketer link codes the site knows without its storage: when the storage is down (or new and empty) an
// inquiry still gets the right 경로 label on Monday. This repository is public, so no names are kept here:
// each code has short check marks of its label, and the name itself is read from the labels of the board.
import { createHash } from 'node:crypto';

const CODES = {
  'snrwx2e54g': ['fb517', '94212', '1acb3'],
  '6fn6wbc3dg': ['9f4bb'],
  'y2hpsjuy47': ['8b9ed'],
  'vx8z73arp7': ['97b00'],
  'rqd9649amr': ['8f11e'],
  'fz9f4xrmyb': ['156f1'],
  'st3zc8yrb4': ['126df'],
  '8bcrf2vbab': ['30e90'],
  'hbvbdeca3z': ['c7e98'],
  'nkdymtj8fh': ['37975'],
  'e3uuparj54': ['570c9'],
  '9sep6drupe': ['fba6b'],
  '8j8fz7tfu8': ['416e1'],
  'xfhba4tyq2': ['093b7'],
  'usgaanahcu': ['7fddf'],
  '5eprnacvbx': ['36b1a'],
  'p6w7yvfg58': ['66d6f'],
  'au327jv94e': ['47d07'],
  'tajxtmu4yp': ['67d46'],
  'atrybjzt97': ['67efd'],
  'cv92add6be': ['13bba'],
  'jnnrvgcy26': ['1a97e', '33810', '10c2f'],
  '8uzusu9z9z': ['0b38a'],
  '245498v6wh': ['5ec25'],
  'qayb57apn8': ['c9a32'],
  'uwnzwbwfp3': ['2d14f'],
};

const norm = (v) => String(v || '').normalize('NFC').replace(/\s+/g, '').replace(/님$/, '').toLowerCase();
export const routeMark = (label) => createHash('sha256').update('affinity-route:' + norm(label)).digest('hex').slice(0, 5);
export const allCodes = () => Object.keys(CODES);
export const knownCode = (code) => Object.hasOwn(CODES, String(code || ''));

// The one label of the board that belongs to this link code; '' when there is none (or more than one).
export function labelForCode(code, labels, codes = CODES) {
  const marks = Object.hasOwn(codes, String(code || '')) ? codes[code] : [];
  for (const mark of marks) {
    const hits = [...(labels || [])].filter((l) => routeMark(l) === mark);
    if (hits.length) return new Set(hits.map(norm)).size === 1 ? hits[0] : '';
  }
  return '';
}
