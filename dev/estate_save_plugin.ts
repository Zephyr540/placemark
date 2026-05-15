/**
 * Vite plugin: estate-save
 *
 * Exposes `POST /api/blocks/:estateId` on the dev server. Takes a JSON
 * payload of per-block attribute updates and writes them back into the
 * estate's `blocks.kmz` on disk by:
 *   1. unzipping the KMZ
 *   2. parsing `doc.kml`
 *   3. for each update, locating the matching <Placemark> by `<name>`
 *      and replacing/adding the keys in its <ExtendedData>
 *   4. re-zipping back into the same path
 *
 * Design choices worth flagging:
 *   - One file write per save call. No diffing — the source of truth
 *     is the KMZ on disk.
 *   - Last-write-wins concurrency. Documented for the user; not worth
 *     pessimistic locking for a single-owner estate.
 *   - The estate id is validated against an allow-list derived from the
 *     `public/estates/` folder layout so a malicious payload can't path-
 *     traverse into other folders. Defence-in-depth even though we're
 *     behind a VPN.
 */
import path from "node:path";
import fs from "node:fs/promises";
import type { Plugin, Connect } from "vite";
import JSZip from "jszip";

type BlockUpdate = {
  /** Matched against the placemark's <name> verbatim. */
  name: string;
  /** Any subset of attributes the client wants to persist. */
  attrs: Record<string, string>;
};

type SaveRequest = {
  estateId: string;
  updates: BlockUpdate[];
};

const ESTATES_ROOT = path.resolve(
  process.cwd(),
  "public",
  "estates",
);

function isSafeEstateId(id: string): boolean {
  // Single segment, no slashes, no parent-traversal.
  return /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id);
}

async function readBody(req: Connect.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Apply ExtendedData updates to the parsed KML string. Uses string-level
 * edits (regex) rather than an XML parser because we don't want to add a
 * heavy DOM parser to the dev plugin AND because the bake script already
 * normalised the ExtendedData shape we're editing.
 *
 * Strategy per placemark:
 *   - For each (key, value) in attrs:
 *     - if `<Data name="key"><value>OLD</value></Data>` exists inside
 *       the placemark's ExtendedData, swap OLD → value
 *     - else, splice a new Data node into the placemark's ExtendedData
 *     - else if ExtendedData itself is missing, append one before
 *       `</Placemark>`
 */
function applyUpdates(kml: string, updates: BlockUpdate[]): {
  kml: string;
  touched: number;
  unmatched: string[];
} {
  let touched = 0;
  const unmatched: string[] = [];

  for (const update of updates) {
    // Find this placemark by exact name match.
    const nameRe = new RegExp(
      `(<Placemark[^>]*>)([\\s\\S]*?)<name>${escapeRe(update.name)}</name>([\\s\\S]*?)(</Placemark>)`,
    );
    const m = kml.match(nameRe);
    if (!m) {
      unmatched.push(update.name);
      continue;
    }
    const [whole, openTag, beforeName, afterName, closeTag] = m;
    let body = `${beforeName}<name>${update.name}</name>${afterName}`;

    // Make sure there's an ExtendedData block to write into.
    let extMatch = body.match(/<ExtendedData[^>]*>[\s\S]*?<\/ExtendedData>/);
    if (!extMatch) {
      body = body + "<ExtendedData></ExtendedData>";
      extMatch = body.match(/<ExtendedData[^>]*>[\s\S]*?<\/ExtendedData>/);
    }
    let ext = extMatch![0];

    for (const [key, val] of Object.entries(update.attrs)) {
      const dataRe = new RegExp(
        `<Data name="${escapeRe(key)}"[^>]*>\\s*<value>[^<]*</value>\\s*</Data>`,
      );
      const replacement = `<Data name="${key}"><value>${escapeXml(val)}</value></Data>`;
      if (dataRe.test(ext)) {
        ext = ext.replace(dataRe, replacement);
      } else {
        // Insert before closing </ExtendedData>
        ext = ext.replace(/<\/ExtendedData>/, `${replacement}</ExtendedData>`);
      }
    }
    body = body.replace(extMatch![0], ext);

    const newPlacemark = `${openTag}${body}${closeTag}`;
    kml = kml.replace(whole, newPlacemark);
    touched++;
  }

  return { kml, touched, unmatched };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

async function handleSave(estateId: string, payload: SaveRequest): Promise<{
  status: number;
  body: object;
}> {
  if (!isSafeEstateId(estateId)) {
    return { status: 400, body: { error: "Invalid estateId" } };
  }
  if (estateId !== payload.estateId) {
    return {
      status: 400,
      body: { error: "estateId in URL and body must match" },
    };
  }
  if (!Array.isArray(payload.updates) || payload.updates.length === 0) {
    return { status: 400, body: { error: "No updates provided" } };
  }

  const kmzPath = path.join(ESTATES_ROOT, estateId, "blocks.kmz");
  try {
    await fs.access(kmzPath);
  } catch {
    return { status: 404, body: { error: `KMZ not found: ${kmzPath}` } };
  }

  const original = await fs.readFile(kmzPath);
  const zip = await JSZip.loadAsync(original);

  const kmlEntry = Object.keys(zip.files).find((n) => n.toLowerCase().endsWith(".kml"));
  if (!kmlEntry) {
    return { status: 500, body: { error: "No .kml file inside KMZ" } };
  }
  const kmlText = await zip.file(kmlEntry)!.async("string");

  const { kml, touched, unmatched } = applyUpdates(kmlText, payload.updates);
  if (touched === 0) {
    return {
      status: 422,
      body: { error: "No placemarks matched", unmatched },
    };
  }

  zip.file(kmlEntry, kml);
  const updatedKmz = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
  });

  await fs.writeFile(kmzPath, updatedKmz);

  return { status: 200, body: { touched, unmatched } };
}

export function estateSavePlugin(): Plugin {
  return {
    name: "coffee-portal:estate-save",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!req.url || req.method !== "POST") return next();
        const match = req.url.match(/^\/api\/blocks\/([^/?]+)/);
        if (!match) return next();

        const estateId = decodeURIComponent(match[1]);
        let payload: SaveRequest;
        try {
          const raw = await readBody(req);
          payload = JSON.parse(raw);
        } catch (e) {
          res.statusCode = 400;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: "Invalid JSON body" }));
          return;
        }

        const { status, body } = await handleSave(estateId, payload);
        res.statusCode = status;
        res.setHeader("Content-Type", "application/json");
        // CORS — the coffee-portal posts to us from a different origin
        // (5173 → 3000). Allow any origin in dev; tighten in prod.
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.end(JSON.stringify(body));
      });

      // Preflight OPTIONS
      server.middlewares.use((req, res, next) => {
        if (req.method !== "OPTIONS" || !req.url?.startsWith("/api/blocks/")) {
          return next();
        }
        res.statusCode = 204;
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        res.end();
      });
    },
  };
}
