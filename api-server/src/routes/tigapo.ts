import { Router, type IRouter, type Request, type Response } from "express";
import { apiKeyMiddleware } from "../lib/apiKeyMiddleware.js";
import { deleteTigapoUploads, tigapoStatus, uploadTigapoFiles } from "../lib/tigapoLocations.js";
import { logger } from "../lib/logger.js";

/** The Tigapo exports used to flag the places that are already Tigapo customers. */
const router: IRouter = Router();
router.use(apiKeyMiddleware);

router.get("/tigapo/files", (_req: Request, res: Response) => {
  res.json(tigapoStatus());
});

router.post("/tigapo/files", async (req: Request, res: Response) => {
  const { files } = req.body as { files?: { name?: unknown; base64?: unknown }[] };
  const uploads = (Array.isArray(files) ? files : []).filter(
    (f): f is { name: string; base64: string } => typeof f?.name === "string" && typeof f?.base64 === "string" && !!f.base64,
  );
  if (uploads.length === 0) {
    res.status(400).json({ error: "No file received" });
    return;
  }
  try {
    const status = await uploadTigapoFiles(uploads);
    logger.info({ files: uploads.map((f) => f.name), locations: status.locations }, "Tigapo exports uploaded");
    res.json(status);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

router.delete("/tigapo/files", async (_req: Request, res: Response) => {
  try {
    res.json(await deleteTigapoUploads());
  } catch (err) {
    logger.error({ err }, "Failed to remove the Tigapo uploads");
    res.status(500).json({ error: "Failed to remove the uploaded files" });
  }
});

export default router;
