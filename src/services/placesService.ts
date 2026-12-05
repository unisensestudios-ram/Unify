import {
  AccessiblePlace,
  AppLanguage,
  CommunityAccessibilityReport,
  CommunityReportType,
  FacilityCategory,
  GeocodeLocationResult,
  RouteDirectionsResult,
  RouteTravelMode,
  WashroomAccessibilityFeatures,
} from "../types";
import { getSpeechLanguage } from "./speechService";

// Tier 2: Check for Google Maps Platform quota exhaustion without falsely triggering on empty results
function checkQuotaExceeded(res: Response, data: any): void {
  const errStatus = data?.error?.status;
  if (
    res.status === 429 ||
    errStatus === "RESOURCE_EXHAUSTED" ||
    errStatus === "OVER_QUERY_LIMIT"
  ) {
    window.dispatchEvent(new CustomEvent("gmp-quota-exceeded"));
  }
}

export async function geocodeLocation(address: string): Promise<GeocodeLocationResult> {
  const language = getSpeechLanguage();
  const res = await fetch(
    `/api/maps/geocode?address=${encodeURIComponent(address)}&language=${encodeURIComponent(language)}`
  );
  const data = await res.json();
  checkQuotaExceeded(res, data);
  if (!res.ok) {
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : data?.error?.message ||
          (language === "hi"
            ? "वह पता या शहर नहीं मिल सका।"
            : "Could not locate that address or city.")
    );
  }
  return data;
}

export async function reverseGeocodeLocation(
  lat: number,
  lng: number
): Promise<GeocodeLocationResult> {
  const language = getSpeechLanguage();
  const res = await fetch(
    `/api/maps/reverse-geocode?lat=${lat}&lng=${lng}&language=${encodeURIComponent(language)}`
  );
  const data = await res.json();
  checkQuotaExceeded(res, data);
  if (!res.ok) {
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : data?.error?.message ||
          (language === "hi"
            ? "क्षेत्र का नाम ज्ञात नहीं हो सका।"
            : "Could not determine area name.")
    );
  }
  return data;
}

export async function searchAccessiblePlaces(params: {
  lat: number;
  lng: number;
  category: FacilityCategory;
  radiusMeters?: number;
  query?: string;
  openNow?: boolean;
  language?: AppLanguage;
}): Promise<AccessiblePlace[]> {
  const language = params.language || getSpeechLanguage();
  const res = await fetch("/api/places/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...params, language }),
  });
  const data = await res.json();
  checkQuotaExceeded(res, data);
  if (!res.ok) {
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : data?.error?.message ||
          (language === "hi"
            ? "आस-पास के स्थान खोजने में त्रुटि हुई।"
            : "Failed to search nearby places.")
    );
  }
  return Array.isArray(data.places) ? data.places : [];
}

export async function getPlaceDetails(
  placeId: string,
  lat?: number,
  lng?: number,
  category?: FacilityCategory
): Promise<AccessiblePlace> {
  const language = getSpeechLanguage();
  const qs = new URLSearchParams();
  if (lat !== undefined) qs.set("lat", String(lat));
  if (lng !== undefined) qs.set("lng", String(lng));
  if (category) qs.set("category", category);
  qs.set("language", language);
  const res = await fetch(`/api/places/${encodeURIComponent(placeId)}?${qs.toString()}`);
  const data = await res.json();
  checkQuotaExceeded(res, data);
  if (!res.ok) {
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : data?.error?.message ||
          (language === "hi"
            ? "स्थान का विवरण लोड नहीं हो सका।"
            : "Failed to load place details.")
    );
  }
  return data.place;
}

export async function computeAccessibleRoute(params: {
  origin: { lat: number; lng: number };
  destination: { lat: number; lng: number };
  travelMode: RouteTravelMode;
  language?: AppLanguage;
}): Promise<RouteDirectionsResult> {
  const language = params.language || getSpeechLanguage();
  const res = await fetch("/api/routes/compute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...params, language }),
  });
  const data = await res.json();
  checkQuotaExceeded(res, data);
  if (!res.ok) {
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : data?.error?.message ||
          (language === "hi"
            ? "रास्ते की गणना करने में त्रुटि हुई।"
            : "Failed to calculate directions.")
    );
  }
  return data.route;
}

export async function fetchPlaceReports(
  placeId: string
): Promise<CommunityAccessibilityReport[]> {
  const language = getSpeechLanguage();
  const res = await fetch(
    `/api/accessibility-reports/${encodeURIComponent(placeId)}?language=${encodeURIComponent(language)}`
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data?.error ||
        (language === "hi"
          ? "सामुदायिक रिपोर्ट लोड नहीं हो सकीं।"
          : "Failed to fetch community reports.")
    );
  }
  return Array.isArray(data.reports) ? data.reports : [];
}

export async function submitAccessibilityReport(params: {
  placeId: string;
  placeName?: string;
  reportType: CommunityReportType;
  note: string;
  features?: Partial<WashroomAccessibilityFeatures>;
}): Promise<CommunityAccessibilityReport> {
  const language = getSpeechLanguage();
  const res = await fetch("/api/accessibility-reports", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...params, language }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data?.error ||
        (language === "hi"
          ? "सुगम्यता रिपोर्ट सहेजने में त्रुटि हुई।"
          : "Failed to submit accessibility report.")
    );
  }
  return data.report;
}

export async function moderateAccessibilityReport(
  reportId: string,
  decision: "verified" | "rejected"
): Promise<CommunityAccessibilityReport> {
  const language = getSpeechLanguage();
  const res = await fetch(
    `/api/accessibility-reports/${encodeURIComponent(reportId)}/moderate`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ decision, language }),
    }
  );
  const data = await res.json();
  if (!res.ok) {
    throw new Error(
      data?.error ||
        (language === "hi"
          ? "रिपोर्ट की समीक्षा करने में त्रुटि हुई।"
          : "Failed to moderate report.")
    );
  }
  return data.report;
}

export function formatDistance(meters: number, language: AppLanguage = getSpeechLanguage()): string {
  if (!Number.isFinite(meters) || meters < 0) return "—";
  if (language === "hi") {
    if (meters < 1000) return `${Math.round(meters)} मी.`;
    return `${(meters / 1000).toFixed(1)} कि.मी.`;
  }
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}
