// Command search: matching and priority order only. The entries themselves are built in app.js.

/** 1: urgent risks, 2: strategic tools, 3: regions, 4: the other assets, which appear only when searched for. */
export const PRIORITIES = [1, 2, 3, 4];

/** The strategic tools in the order they are offered. `words` are extra search terms in both languages. */
export const TOOLS = [
  { id: "scenario", icon: "scenario", words: "القرار والمخاطر المخاطر المالية خطر خطة موجات موجز decision risk plan waves brief ماذا لو محاكي محاكاة توفير ميزانية كلفة تكلفة دورة الحياة what if simulator savings budget lcc life cycle cost defer coat wash" },
  { id: "passport", icon: "passport", words: "جواز السلامة الموثق بصمة تأمين رقابة integrity passport sha-256 fingerprint qr insurance audit" },
  { id: "mission", icon: "mission", words: "مخطط مهام مهمة الروبوتات روبوت زاحف طقس تنبؤ نافذة 3d robot robotics crawler mission path weather forecast window" },
  { id: "vision", icon: "camera", words: "التشخيص الفحص البصري صورة صور كاميرا صدأ طلاء iso 4628 visual inspection photo camera rust ri grade" },
  { id: "orders", icon: "order", words: "أوامر أمر عمل صيانة sap pm ibm maximo cmms work order maintenance" },
];

/** Lower case, without diacritics or punctuation, with one form for the Arabic letters and digits people type differently. */
export const normalize = (text) => String(text).normalize("NFKD").replace(/[\p{M}ـ]/gu, "").toLowerCase()
  .replaceAll("ة", "ه").replaceAll("ى", "ي")
  .replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15))
  .replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim();

/**
 * Entries that contain every typed word, by priority and then in the order given. Entries marked `extra` appear only
 * when something is typed. A tag matches with or without its hyphen.
 */
export function rankEntries(entries, query) {
  const words = normalize(query).split(" ").filter(Boolean);
  const matches = ({ title, detail = "", words: terms = "", extra }) => {
    if (!words.length) return !extra;
    const text = normalize(`${title} ${detail} ${terms}`), joined = text.replaceAll("-", "");
    return words.every((word) => text.includes(word) || joined.includes(word));
  };
  return entries.filter(matches).sort((a, b) => a.priority - b.priority);
}
