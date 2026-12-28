// White-label identity: the facility's name and logo. They stay on this device and are presentation only.
export const BRAND_KEY = "rasd-brand";
export const MAX_NAME = 60;
export const MAX_LOGO_MB = 5;
/** Longest side of the stored logo: sharp on paper and small enough for localStorage. */
const LOGO_SIZE = 256;
const LOGO = /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/;

export const createBrand = ({ name, logo } = {}) => ({
  name: typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME).trim() : "",
  logo: typeof logo === "string" && LOGO.test(logo) ? logo : null,
});

/** The saved identity; anything unreadable gives the platform's own. */
export function readBrand(text) {
  try { return createBrand(JSON.parse(text) ?? {}); } catch { return createBrand(); }
}

/** Redraws the picked image as a small PNG, so nothing else in the file (such as a script in an SVG) is kept. */
export async function logoFromFile(file) {
  const image = new Image();
  image.src = URL.createObjectURL(file);
  try {
    await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error("The image could not be read")); });
    // An SVG may have no size of its own.
    const width = image.naturalWidth || LOGO_SIZE, height = image.naturalHeight || LOGO_SIZE;
    const share = LOGO_SIZE / Math.max(width, height, file.type === "image/svg+xml" ? 0 : LOGO_SIZE);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * share));
    canvas.height = Math.max(1, Math.round(height * share));
    const context = canvas.getContext("2d");
    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(image.src);
  }
}
