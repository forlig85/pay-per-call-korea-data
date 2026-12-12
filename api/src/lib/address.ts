/**
 * Korean address normalizer — deterministic parsing of a Korean postal address into
 * sido / sigungu / road / building number / detail.
 *
 * Scope: it normalizes the text an LLM or a form receives ("경기 용인시 수지구 포은대로 123 4층").
 * It is NOT a geocoder and NOT a building-registry lookup: it does not verify that the address
 * exists, and it does not touch the 도로명주소 API.
 */

export interface Sido {
  short: string;
  full: string;
  code: string;
}

export const SIDO: Sido[] = [
  { short: "서울", full: "서울특별시", code: "11" },
  { short: "부산", full: "부산광역시", code: "26" },
  { short: "대구", full: "대구광역시", code: "27" },
  { short: "인천", full: "인천광역시", code: "28" },
  { short: "광주", full: "광주광역시", code: "29" },
  { short: "대전", full: "대전광역시", code: "30" },
  { short: "울산", full: "울산광역시", code: "31" },
  { short: "세종", full: "세종특별자치시", code: "36" },
  { short: "경기", full: "경기도", code: "41" },
  { short: "강원", full: "강원특별자치도", code: "42" },
  { short: "충북", full: "충청북도", code: "43" },
  { short: "충남", full: "충청남도", code: "44" },
  { short: "전북", full: "전북특별자치도", code: "45" },
  { short: "전남", full: "전라남도", code: "46" },
  { short: "경북", full: "경상북도", code: "47" },
  { short: "경남", full: "경상남도", code: "48" },
  { short: "제주", full: "제주특별자치도", code: "50" },
];

const ALIASES: Record<string, string> = {
  서울시: "서울",
  서울특별시: "서울",
  부산시: "부산",
  부산광역시: "부산",
  대구시: "대구",
  대구광역시: "대구",
  인천시: "인천",
  인천광역시: "인천",
  광주시: "광주",
  광주광역시: "광주",
  대전시: "대전",
  대전광역시: "대전",
  울산시: "울산",
  울산광역시: "울산",
  세종시: "세종",
  세종특별자치시: "세종",
  경기도: "경기",
  강원도: "강원",
  강원특별자치도: "강원",
  충청북도: "충북",
  충북도: "충북",
  충청남도: "충남",
  충남도: "충남",
  전라북도: "전북",
  전북도: "전북",
  전북특별자치도: "전북",
  전라남도: "전남",
  전남도: "전남",
  경상북도: "경북",
  경북도: "경북",
  경상남도: "경남",
  경남도: "경남",
  제주도: "제주",
  제주특별자치도: "제주",
};

const ROAD_RE = /(대로|로|길)\d*(번길)?$/;
const LOT_RE = /(동|읍|면|리)$/;
const BUILDING_RE = /^(\d{1,5})(?:-(\d{1,5}))?$/;

export interface NormalizedAddress {
  input: string;
  normalized: string;
  postal_code: string | null;
  sido: Sido | null;
  sigungu: string | null;
  road: string | null;
  /** 동/읍/면 of a lot-number address (지번 주소), e.g. 역삼동 */
  dong: string | null;
  building_number: { main: string; sub: string | null } | null;
  lot_number: { main: string; sub: string | null } | null;
  detail: string | null;
  kind: "road" | "lot" | "unknown";
  warnings: string[];
}

function toHalfWidth(text: string): string {
  return text.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0)).replace(/\u3000/g, " ");
}

function resolveSido(token: string): Sido | null {
  const cleaned = token.replace(/[(),.]/g, "");
  const short = ALIASES[cleaned] ?? cleaned;
  return SIDO.find((s) => s.short === short) ?? null;
}

function numberParts(token: string): { main: string; sub: string | null } | null {
  const m = BUILDING_RE.exec(token);
  if (!m) return null;
  return { main: m[1], sub: m[2] ?? null };
}

export function parseAddress(input: string): NormalizedAddress {
  const warnings: string[] = [];
  const raw = String(input ?? "").trim();
  let text = toHalfWidth(raw).replace(/,/g, " ").replace(/\s+/g, " ").trim();

  let postalCode: string | null = null;
  const postal = /^(?:\((\d{5})\)|\[(\d{5})\]|우\)?\s*(\d{5}))\s*/.exec(text);
  if (postal) {
    postalCode = postal[1] ?? postal[2] ?? postal[3] ?? null;
    text = text.slice(postal[0].length).trim();
  }

  let tokens = text.split(" ").filter(Boolean);
  let sido: Sido | null = null;
  if (tokens.length > 0) {
    const candidate = resolveSido(tokens[0]);
    if (candidate) {
      sido = candidate;
      tokens = tokens.slice(1);
    } else {
      warnings.push("No 시·도 matched in the first token; the address may be incomplete.");
    }
  }

  let sigungu: string | null = null;
  const sigunguParts: string[] = [];
  while (tokens.length > 0 && /(시|군|구)$/.test(tokens[0]) && sigunguParts.length < 2) {
    sigunguParts.push(tokens.shift() as string);
  }
  if (sigunguParts.length > 0) sigungu = sigunguParts.join(" ");

  let road: string | null = null;
  let dong: string | null = null;
  let buildingNumber: { main: string; sub: string | null } | null = null;
  let lotNumber: { main: string; sub: string | null } | null = null;
  let kind: NormalizedAddress["kind"] = "unknown";
  let detail: string | null = null;

  const roadToggles = tokens.findIndex((t) => ROAD_RE.test(t) && t.length > 1);
  if (roadToggles >= 0) {
    kind = "road";
    road = tokens[roadToggles];
    const rest = tokens.slice(roadToggles + 1);
    if (rest.length > 0) {
      const number = numberParts(rest[0]);
      if (number) {
        buildingNumber = number;
        detail = rest.slice(1).join(" ") || null;
      } else {
        detail = rest.join(" ") || null;
      }
    }
  } else {
    const lotToggle = tokens.findIndex((t) => LOT_RE.test(t));
    if (lotToggle >= 0) {
      kind = "lot";
      const lotTokens = tokens.slice(0, lotToggle + 1).join(" ");
      const rest = tokens.slice(lotToggle + 1);
      const number = rest.length > 0 ? numberParts(rest[0]) : null;
      if (number) {
        lotNumber = number;
        detail = rest.slice(1).join(" ") || null;
      } else {
        detail = rest.join(" ") || null;
      }
      dong = lotTokens;
    } else if (tokens.length > 0) {
      detail = tokens.join(" ");
      warnings.push("Could not find a road name (…로/…길) or a lot number (…동/…읍/…면).");
    }
  }

  const normalizedParts = [
    sido?.full ?? "",
    sigungu ?? "",
    dong ?? "",
    road ?? "",
    buildingNumber ? `${buildingNumber.main}${buildingNumber.sub ? `-${buildingNumber.sub}` : ""}` : "",
    detail ?? "",
  ].filter(Boolean);

  return {
    input: raw,
    normalized: normalizedParts.join(" ").trim(),
    postal_code: postalCode,
    sido,
    sigungu,
    road,
    dong,
    building_number: buildingNumber,
    lot_number: lotNumber,
    detail,
    kind,
    warnings,
  };
}
