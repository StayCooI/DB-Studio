import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCE_CATALOG_ENTRIES } from '../src/data/sourceCatalog.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const materialsDir = path.join(root, 'materials');
const bundledDir = path.join(root, 'bundled-docs');
const filesDir = path.join(bundledDir, 'files');
const manifestPath = path.join(bundledDir, 'manifest.json');
const tsOutputPath = path.join(root, 'src', 'data', 'bundledDocuments.ts');

const MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.sql': 'text/sql; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

const TEXTBOOK_CITED_SLIDES = new Set([
  'slide-it3090-01',
  'slide-it3090-10',
  'slide-it3090-11',
  'slide-it3090-13t',
]);

// Normalized [x1, y1, x2, y2] (top-left origin) PII redaction regions verified in Review Gate 1.
const REDACTION_SPECS = {
  'exam-ck-20232': {
    ...Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i + 1, [[0.255, 0.255, 0.395, 0.295]]])),
    18: [[0.048, 0.045, 0.238, 0.112]],
    19: [[0.048, 0.020, 0.185, 0.095]],
    25: [[0.048, 0.018, 0.195, 0.056]],
    27: [[0.048, 0.064, 0.212, 0.132]],
    29: [[0.048, 0.038, 0.210, 0.114]],
    32: [[0.048, 0.022, 0.125, 0.114]],
  },
  'exam-ck-20222': {
    1: [[0.115, 0.135, 0.815, 0.185]],
  },
  'exam-ck-20202': {
    1: [[0.355, 0.900, 0.650, 0.975], [0.722, 0.718, 0.848, 0.828]],
    2: [[0.355, 0.900, 0.650, 0.975]],
    3: [[0.355, 0.900, 0.650, 0.975], [0.068, 0.302, 0.098, 0.330]],
    4: [[0.355, 0.900, 0.650, 0.975]],
    ...Object.fromEntries(Array.from({ length: 17 }, (_, i) => [i + 6, [[0.355, 0.900, 0.650, 0.975]]])),
  },
  'exam-ck-20192': {
    8: [[0.248, 0.790, 0.710, 0.825]],
    9: [[0.703, 0.102, 0.952, 0.161]],
    10: [[0.686, 0.108, 0.954, 0.164]],
    11: [[0.694, 0.108, 0.954, 0.164]],
  },
  'exam-ck-20191': {
    1: [[0.611, 0.111, 0.840, 0.149]],
    2: [[0.611, 0.015, 0.873, 0.076]],
    3: [[0.542, 0.120, 0.794, 0.167]],
    4: [[0.572, 0.111, 0.806, 0.163]],
    5: [[0.637, 0.102, 0.868, 0.143]],
    6: [[0.658, 0.066, 0.896, 0.118]],
    8: [[0.689, 0.198, 0.980, 0.225]],
    9: [[0.592, 0.292, 0.869, 0.325]],
    10: [[0.586, 0.299, 0.863, 0.334]],
    11: [[0.526, 0.262, 0.796, 0.293]],
    12: [[0.520, 0.256, 0.787, 0.287]],
    13: [[0.496, 0.185, 0.763, 0.216]],
  },
  'exam-moodle-ck-2020': {
    1: [[0.611, 0.111, 0.840, 0.149]],
    2: [[0.611, 0.015, 0.873, 0.076]],
    3: [[0.542, 0.120, 0.794, 0.167]],
    4: [[0.572, 0.111, 0.806, 0.163]],
    5: [[0.637, 0.102, 0.868, 0.143]],
    6: [[0.658, 0.066, 0.896, 0.118]],
    8: [[0.689, 0.198, 0.980, 0.225]],
    9: [[0.592, 0.292, 0.869, 0.325]],
    10: [[0.586, 0.299, 0.863, 0.334]],
    11: [[0.526, 0.262, 0.796, 0.293]],
    12: [[0.520, 0.256, 0.787, 0.287]],
    13: [[0.496, 0.185, 0.763, 0.216]],
  },
};

if (!fs.existsSync(materialsDir)) {
  throw new Error(`Không tìm thấy thư mục materials tại ${materialsDir}`);
}

const filesByShaPrefix = new Map();
function walkMaterials(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkMaterials(full);
    } else if (entry.isFile()) {
      const buf = fs.readFileSync(full);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      const prefix = sha256.slice(0, 12);
      const list = filesByShaPrefix.get(prefix) ?? [];
      list.push({ fullPath: full, sha256, sizeBytes: buf.length });
      filesByShaPrefix.set(prefix, list);
    }
  }
}
walkMaterials(materialsDir);

fs.mkdirSync(filesDir, { recursive: true });
for (const existing of fs.readdirSync(filesDir)) {
  fs.rmSync(path.join(filesDir, existing), { recursive: true, force: true });
}

const manifestEntries = [];
let totalBytes = 0;

for (const entry of SOURCE_CATALOG_ENTRIES) {
  let ext = '.pdf';
  let destPath = '';
  let sizeBytes = 0;
  let bundledSha = '';
  let rightsNotice = 'PO-authorized HUST course distribution';
  let isRedactedPublicDerivative = false;
  let originalSourceSha256;
  let redactionNotes = null;

  if (Array.isArray(entry.convertedFromSourceFiles) && entry.convertedFromSourceFiles.length > 0) {
    const sourcePages = [...entry.convertedFromSourceFiles].sort((a, b) => a.page - b.page);
    const resolvedImages = sourcePages.map((src) => {
      const prefix = src.sha256.slice(0, 12).toLowerCase();
      const matches = (filesByShaPrefix.get(prefix) ?? []).filter((m) => m.sha256 === src.sha256);
      if (matches.length !== 1) {
        throw new Error(
          `Không tìm thấy đúng 1 ảnh nguồn SHA-256 ${src.sha256} (${src.fileName}) cho "${entry.materialId}".`,
        );
      }
      return matches[0].fullPath;
    });

    ext = '.pdf';
    const safeRelPath = `files/${entry.materialId}${ext}`;
    destPath = path.join(bundledDir, safeRelPath);
    const pyBin = fs.existsSync('/opt/anaconda3/bin/python3') ? '/opt/anaconda3/bin/python3' : 'python3';
    const pyScript = `
import fitz, sys
out_path = sys.argv[1]
title = sys.argv[2]
imgs = sys.argv[3:]
doc = fitz.open()
for img_path in imgs:
    img_doc = fitz.open(img_path)
    rect = img_doc[0].rect
    img_doc.close()
    page = doc.new_page(width=rect.width, height=rect.height)
    page.insert_image(rect, filename=img_path)
doc.set_metadata({
    "title": title,
    "creator": "DB Studio lossless multi-image PDF assembler",
    "creationDate": "D:20261205000000Z",
    "modDate": "D:20261205000000Z",
})
doc.save(out_path, deflate=True, garbage=4, no_new_id=True)
doc.close()
`;
    execFileSync(pyBin, ['-c', pyScript, destPath, entry.title, ...resolvedImages], { stdio: 'inherit' });
    const bytes = fs.readFileSync(destPath);
    sizeBytes = bytes.length;
    bundledSha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (entry.expectedSha256Prefix && !bundledSha.startsWith(entry.expectedSha256Prefix.toLowerCase())) {
      throw new Error(
        `Converted PDF SHA-256 mismatch for "${entry.materialId}": got ${bundledSha}, expected prefix ${entry.expectedSha256Prefix}`,
      );
    }
    rightsNotice = `PO-authorized; lossless 2-page PDF converted without crop/text modification from 2 original JPEGs: ${sourcePages.map((s) => `${s.fileName} (${s.sha256.slice(0, 12)})`).join(', ')}`;
  } else if (entry.isRedactedPublicDerivative) {
    const srcPrefix = entry.sourceExpectedSha256Prefix;
    if (!srcPrefix) {
      throw new Error(`Redacted entry "${entry.materialId}" thiếu sourceExpectedSha256Prefix.`);
    }
    const matches = filesByShaPrefix.get(srcPrefix) ?? [];
    if (matches.length !== 1) {
      throw new Error(
        `Không tìm thấy đúng 1 file nguồn SHA-256 prefix ${srcPrefix} cho "${entry.materialId}" (tìm thấy ${matches.length}).`,
      );
    }
    const matched = matches[0];
    const spec = REDACTION_SPECS[entry.materialId];
    if (!spec) {
      throw new Error(`Thiếu REDACTION_SPECS cho "${entry.materialId}".`);
    }
    ext = '.pdf';
    const safeRelPath = `files/${entry.materialId}${ext}`;
    destPath = path.join(bundledDir, safeRelPath);
    const pyBin = fs.existsSync('/opt/anaconda3/bin/python3') ? '/opt/anaconda3/bin/python3' : 'python3';
    const pyRedact = `
import fitz, json, sys
src_path, out_path, title, spec_json = sys.argv[1:5]
spec = {int(k): v for k, v in json.loads(spec_json).items()}
doc = fitz.open(src_path)
for pnum, boxes in spec.items():
    if 1 <= pnum <= len(doc):
        pg = doc[pnum - 1]
        r = pg.rect
        for x1, y1, x2, y2 in boxes:
            rect = fitz.Rect(x1 * r.width, y1 * r.height, x2 * r.width, y2 * r.height)
            pg.add_redact_annot(rect, text="[PII REDACTED]", fill=(0.90, 0.90, 0.90))
        pg.apply_redactions(images=fitz.PDF_REDACT_IMAGE_PIXELS)
doc.set_metadata({
    "title": title,
    "author": "",
    "subject": "DB Studio PII-redacted public exam derivative",
    "creator": "DB Studio deterministic PII redactor",
    "producer": "PyMuPDF",
    "creationDate": "D:20261205000000Z",
    "modDate": "D:20261205000000Z",
})
doc.save(out_path, deflate=True, garbage=4, no_new_id=True)
doc.close()
`;
    execFileSync(pyBin, ['-c', pyRedact, matched.fullPath, destPath, entry.title, JSON.stringify(spec)], {
      stdio: 'inherit',
    });
    const bytes = fs.readFileSync(destPath);
    sizeBytes = bytes.length;
    bundledSha = crypto.createHash('sha256').update(bytes).digest('hex');
    if (entry.expectedSha256Prefix && !bundledSha.startsWith(entry.expectedSha256Prefix.toLowerCase())) {
      throw new Error(
        `Redacted PDF SHA-256 mismatch for "${entry.materialId}": got ${bundledSha}, expected prefix ${entry.expectedSha256Prefix}`,
      );
    }
    isRedactedPublicDerivative = true;
    originalSourceSha256 = matched.sha256;
    redactionNotes = entry.redactionNotes ?? null;
    rightsNotice = `PO-authorized; deterministic PII-redacted public derivative of original (${matched.sha256.slice(0, 12)})`;
  } else {
    if (!entry.expectedSha256Prefix) {
      throw new Error(`Catalog entry "${entry.materialId}" thiếu expectedSha256Prefix.`);
    }
    const matches = filesByShaPrefix.get(entry.expectedSha256Prefix) ?? [];
    if (matches.length !== 1) {
      throw new Error(
        `Không tìm thấy đúng 1 file khớp SHA-256 prefix ${entry.expectedSha256Prefix} cho "${entry.materialId}" (tìm thấy ${matches.length}).`,
      );
    }
    const matched = matches[0];
    ext = path.extname(matched.fullPath).toLowerCase() || '.bin';
    const safeRelPath = `files/${entry.materialId}${ext}`;
    destPath = path.join(bundledDir, safeRelPath);

    fs.copyFileSync(matched.fullPath, destPath);
    bundledSha = crypto.createHash('sha256').update(fs.readFileSync(destPath)).digest('hex');
    if (bundledSha !== matched.sha256) {
      throw new Error(`SHA-256 mismatch sau khi sao chép ${entry.materialId}.`);
    }
    sizeBytes = matched.sizeBytes;

    const origRel = path.relative(materialsDir, matched.fullPath);
    if (/cuuduongthancong/i.test(origRel)) {
      rightsNotice = 'PO-authorized; original source filename carried [cuuduongthancong.com] tag (canonical path cleaned)';
    } else if (TEXTBOOK_CITED_SLIDES.has(entry.materialId)) {
      rightsNotice = 'PO-authorized course slides; contains embedded third-party textbook copyright citations';
    }
  }

  const safeRelPath = `files/${entry.materialId}${ext}`;
  totalBytes += sizeBytes;
  manifestEntries.push({
    materialId: entry.materialId,
    relativePath: safeRelPath,
    originalFileName: entry.localFileName,
    displayName: entry.title,
    mimeType: MIME_BY_EXT[ext] ?? 'application/octet-stream',
    pageCount: entry.totalPages ?? (ext === '.jpg' || ext === '.png' ? 1 : null),
    sizeBytes,
    sha256: bundledSha,
    category: entry.category,
    containsAnswer: entry.containsAnswer,
    ...(isRedactedPublicDerivative ? { isRedactedPublicDerivative: true, originalSourceSha256, redactionNotes } : {}),
    ...(entry.convertedFromSourceFiles ? { convertedFromSourceFiles: entry.convertedFromSourceFiles } : {}),
    sourceVersion: 'v1.0.0',
    distributionStatus: 'bundled_offline_ready',
    rightsNotice,
  });
}

const manifestPayload = {
  schemaVersion: 1,
  sourceVersion: 'v1.0.0',
  totalCount: manifestEntries.length,
  totalBytes,
  entries: manifestEntries,
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifestPayload, null, 2)}\n`, 'utf8');

const tsBanner = `// AUTO-GENERATED by scripts/sync-bundled-docs.mjs — do not edit manually.
import type { ConvertedSourceFileInfo, SourceCategory } from './sourceCatalog';

export interface BundledDocumentEntry {
  materialId: string;
  relativePath: string;
  originalFileName: string;
  displayName: string;
  mimeType: string;
  pageCount: number | null;
  sizeBytes: number;
  sha256: string;
  category: SourceCategory;
  containsAnswer: true | false | 'unknown';
  isRedactedPublicDerivative?: boolean;
  originalSourceSha256?: string;
  redactionNotes?: string | null;
  convertedFromSourceFiles?: ConvertedSourceFileInfo[];
  sourceVersion: string;
  distributionStatus: 'bundled_offline_ready';
  rightsNotice: string;
}

export const BUNDLED_DOCUMENTS_LIST: BundledDocumentEntry[] = ${JSON.stringify(manifestEntries, null, 2)};

export const BUNDLED_DOCUMENTS_BY_ID: Record<string, BundledDocumentEntry> = Object.fromEntries(
  BUNDLED_DOCUMENTS_LIST.map((entry) => [entry.materialId, entry]),
);

export const BUNDLED_DOCUMENTS_TOTAL_BYTES = ${totalBytes};

export function getBundledDocumentAssetUrl(materialId: string, page?: number | null): string {
  const base = \`/bundled-docs/\${encodeURIComponent(materialId)}\`;
  const entry = BUNDLED_DOCUMENTS_BY_ID[materialId];
  const isPdf = entry ? entry.mimeType === 'application/pdf' || entry.relativePath.endsWith('.pdf') : true;
  if (isPdf && page != null && Number.isFinite(page) && page > 0) {
    return \`\${base}#page=\${Math.floor(page)}\`;
  }
  return base;
}
`;

fs.writeFileSync(tsOutputPath, tsBanner, 'utf8');
console.log(
  `Synced ${manifestEntries.length}/${SOURCE_CATALOG_ENTRIES.length} bundled documents (${(totalBytes / (1024 * 1024)).toFixed(2)} MB) -> bundled-docs/`,
);
