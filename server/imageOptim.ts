/**
 * Makes product photos small enough for phones.
 *
 * Every /public-objects image is served resized (900px wide unless ?w= asks otherwise) and recompressed, as WebP when the
 * browser accepts it. The result is cached on disk so each photo is only processed once. The original file is never changed;
 * add ?original=1 to download it untouched. If anything goes wrong the caller falls back to serving the original.
 */
import type { Request, Response } from "express";
import sharp from "sharp";
import fs from "fs";
import path from "path";
import crypto from "crypto";

const CACHE_DIR = path.resolve(process.cwd(), ".image-cache");
const WIDTHS = [200, 400, 600, 900, 1200, 1600]; // fixed steps, so URLs cannot fill the disk with endless variants
const DEFAULT_WIDTH = 900;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
const inFlight = new Map<string, Promise<boolean>>();

type Loader = () => Promise<{ buffer: Buffer; contentType: string } | null>;

export async function serveOptimisedImage(req: Request, res: Response, filePath: string, load: Loader): Promise<boolean> {
  if (req.query.original || !/\.(jpe?g|png|webp)$/i.test(filePath)) return false;
  const asked = parseInt(String(req.query.w || "")) || DEFAULT_WIDTH;
  const width = WIDTHS.find((w) => w >= asked) || WIDTHS[WIDTHS.length - 1];
  const format = String(req.headers.accept || "").includes("image/webp") ? "webp" : /\.png$/i.test(filePath) ? "png" : "jpeg";
  const file = path.join(CACHE_DIR, crypto.createHash("sha1").update(`${filePath}|${width}|${format}`).digest("hex") + "." + format);

  const fresh = async () => { try { return Date.now() - (await fs.promises.stat(file)).mtimeMs < TTL_MS; } catch { return false; } };
  try {
    if (!(await fresh())) {
      let job = inFlight.get(file);
      if (!job) {
        job = (async () => {
          const obj = await load();
          if (!obj) return false;
          let img = sharp(obj.buffer).rotate().resize({ width, withoutEnlargement: true });
          img = format === "webp" ? img.webp({ quality: 74 }) : format === "png" ? img.png({ compressionLevel: 9, palette: true }) : img.jpeg({ quality: 74, progressive: true, mozjpeg: true });
          const out = await img.toBuffer();
          await fs.promises.mkdir(CACHE_DIR, { recursive: true });
          const tmp = `${file}.${process.pid}.tmp`;
          await fs.promises.writeFile(tmp, out);
          await fs.promises.rename(tmp, file);
          return true;
        })().finally(() => inFlight.delete(file));
        inFlight.set(file, job);
      }
      if (!(await job)) return false;
    }
    const body = await fs.promises.readFile(file);
    res.set({ "Content-Type": `image/${format}`, "Content-Length": String(body.length), "Cache-Control": "public, max-age=604800, immutable", Vary: "Accept" });
    res.send(body);
    return true;
  } catch (e: any) {
    console.warn("[ImageOptim] serving original:", filePath, e?.message || e);
    return false;
  }
}
