import React, { useState, useEffect, useRef, useMemo, useCallback } from "react";
import {
  APIProvider,
  Map as GoogleMap,
  AdvancedMarker,
  useMap,
  useMapsLibrary,
} from "@vis.gl/react-google-maps";
import {
  AccessibilityFeatureStatus,
  AccessibilitySettings,
  AccessiblePlace,
  CommunityReportType,
  FacilityCategory,
  GeocodeLocationResult,
  RouteDirectionsResult,
  RouteTravelMode,
  TrackerFilters,
  TrackerSortBy,
  UserProfile,
  WashroomAccessibilityFeatures,
} from "../types";
import {
  computeAccessibleRoute,
  formatDistance,
  geocodeLocation,
  getPlaceDetails,
  moderateAccessibilityReport,
  reverseGeocodeLocation,
  searchAccessiblePlaces,
  submitAccessibilityReport,
} from "../services/placesService";
import {
  announceToScreenReader,
  playEarcon,
  speakText,
  stopSpeaking,
  triggerHaptic,
} from "../services/speechService";
import {
  Accessibility,
  AlertTriangle,
  Building2,
  Bus,
  Car,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Compass,
  ExternalLink,
  Filter,
  Footprints,
  Globe,
  HelpCircle,
  Hospital,
  LocateFixed,
  Map as MapIcon,
  MapPin,
  Navigation,
  Phone,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Utensils,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import { useLanguage } from "../i18n/LanguageContext";

interface AccessibilityTrackerModeProps {
  settings: AccessibilitySettings;
  userProfile: UserProfile;
}

const MAPS_API_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || "";
const GMP_ATTRIBUTION_IDS = ["gmp_mcp_codeassist_v1_aistudio"];

interface CategoryConfig {
  id: FacilityCategory;
  label: string;
  shortLabel: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
}

const CATEGORY_ICONS: Record<FacilityCategory, React.ComponentType<{ className?: string }>> = {
  washrooms: Accessibility,
  parking: Car,
  restaurants: Utensils,
  hospitals: Hospital,
  "public-places": Building2,
  transport: Bus,
};

const CATEGORY_ORDER: FacilityCategory[] = [
  "washrooms",
  "parking",
  "restaurants",
  "hospitals",
  "public-places",
  "transport",
];

const CHECKLIST_KEYS: Array<keyof WashroomAccessibilityFeatures> = [
  "wheelchairAccessibleEntrance",
  "stepFreeAccess",
  "wheelchairAccessibleStall",
  "grabBars",
  "accessibleSink",
  "adequateManoeuvringSpace",
  "accessibleDoor",
  "genderNeutralWashroom",
];

interface MapControllerProps {
  origin: { lat: number; lng: number } | null;
  places: AccessiblePlace[];
  selectedPlace: AccessiblePlace | null;
  activeRoute: RouteDirectionsResult | null;
}

const MapController: React.FC<MapControllerProps> = ({
  origin,
  places,
  selectedPlace,
  activeRoute,
}) => {
  const map = useMap();
  const geometryLib = useMapsLibrary("geometry");
  const polylineRef = useRef<google.maps.Polyline | null>(null);

  useEffect(() => {
    if (!map || activeRoute) return;
    if (selectedPlace) {
      map.panTo(selectedPlace.location);
      const currentZoom = map.getZoom() ?? 14;
      if (currentZoom < 15) {
        map.setZoom(15);
      }
      return;
    }
    if (origin && places.length > 0 && typeof google !== "undefined" && google.maps?.LatLngBounds) {
      const bounds = new google.maps.LatLngBounds();
      bounds.extend(origin);
      places.slice(0, 10).forEach((p) => bounds.extend(p.location));
      map.fitBounds(bounds, { top: 48, right: 48, bottom: 48, left: 48 });
    } else if (origin) {
      map.panTo(origin);
      map.setZoom(14);
    }
  }, [map, origin, places, selectedPlace, activeRoute]);

  useEffect(() => {
    if (polylineRef.current) {
      polylineRef.current.setMap(null);
      polylineRef.current = null;
    }

    if (!map || !geometryLib || !activeRoute?.encodedPolyline) {
      return;
    }

    try {
      const path = geometryLib.encoding.decodePath(activeRoute.encodedPolyline);
      if (!path || path.length === 0) return;

      const poly = new google.maps.Polyline({
        path,
        strokeColor: "#245F56",
        strokeOpacity: 0.95,
        strokeWeight: 6,
        geodesic: true,
        map,
      });
      polylineRef.current = poly;

      const bounds = new google.maps.LatLngBounds();
      path.forEach((pt) => bounds.extend(pt));
      map.fitBounds(bounds, { top: 56, right: 56, bottom: 56, left: 56 });
    } catch (err) {
      console.warn("Polyline decode error:", err);
    }

    return () => {
      if (polylineRef.current) {
        polylineRef.current.setMap(null);
        polylineRef.current = null;
      }
    };
  }, [map, geometryLib, activeRoute]);

  return null;
};

export const AccessibilityTrackerMode: React.FC<AccessibilityTrackerModeProps> = ({
  settings,
}) => {
  const { language, t } = useLanguage();

  const facilityCategories = useMemo<CategoryConfig[]>(
    () =>
      CATEGORY_ORDER.map((id) => ({
        id,
        label: t.tracker.categories[id].label,
        shortLabel: t.tracker.categories[id].short,
        description: t.tracker.categories[id].desc,
        icon: CATEGORY_ICONS[id],
      })),
    [t]
  );

  const washroomChecklistLabels = useMemo(
    () =>
      CHECKLIST_KEYS.map((key) => ({
        key,
        label: t.tracker.checklist[key],
      })),
    [t]
  );

  const [origin, setOrigin] = useState<GeocodeLocationResult | null>(null);
  const [locationSource, setLocationSource] = useState<"gps" | "manual" | null>(null);
  const [permissionState, setPermissionState] = useState<
    "idle" | "requesting" | "granted" | "denied" | "error"
  >("idle");
  const [locationError, setLocationError] = useState<string | null>(null);
  const [manualAddressInput, setManualAddressInput] = useState<string>("");
  const [isGeocoding, setIsGeocoding] = useState<boolean>(false);

  const [selectedCategory, setSelectedCategory] = useState<FacilityCategory>("washrooms");
  const [keywordQuery, setKeywordQuery] = useState<string>("");
  const [places, setPlaces] = useState<AccessiblePlace[]>([]);
  const [isSearching, setIsSearching] = useState<boolean>(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [showFilters, setShowFilters] = useState<boolean>(false);
  const [filters, setFilters] = useState<TrackerFilters>({
    wheelchairAccessible: false,
    stepFreeEntrance: false,
    grabBars: false,
    accessibleStall: false,
    verifiedOnly: false,
    openNowOnly: false,
    maxDistanceMeters: 3000,
  });
  const [sortBy, setSortBy] = useState<TrackerSortBy>("nearest");
  const [mobileViewMode, setMobileViewMode] = useState<"split" | "list" | "map">("split");

  const [selectedPlace, setSelectedPlace] = useState<AccessiblePlace | null>(null);
  const [hoveredPlaceId, setHoveredPlaceId] = useState<string | null>(null);
  const [isLoadingDetails, setIsLoadingDetails] = useState<boolean>(false);
  const [showOpeningHours, setShowOpeningHours] = useState<boolean>(false);

  const [travelMode, setTravelMode] = useState<RouteTravelMode>("WALK");
  const [activeRoute, setActiveRoute] = useState<RouteDirectionsResult | null>(null);
  const [isComputingRoute, setIsComputingRoute] = useState<boolean>(false);
  const [routeError, setRouteError] = useState<string | null>(null);

  const [showReportForm, setShowReportForm] = useState<boolean>(false);
  const [reportType, setReportType] = useState<CommunityReportType>("feature_update");
  const [reportNote, setReportNote] = useState<string>("");
  const [reportFeatures, setReportFeatures] = useState<Partial<WashroomAccessibilityFeatures>>({});
  const [isSubmittingReport, setIsSubmittingReport] = useState<boolean>(false);
  const [reportFeedback, setReportFeedback] = useState<string | null>(null);
  const [moderatingReportId, setModeratingReportId] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      stopSpeaking();
    };
  }, []);

  const runPlacesSearch = useCallback(
    async (
      targetOrigin: GeocodeLocationResult,
      category: FacilityCategory,
      radiusMeters: number,
      queryStr: string,
      openNow: boolean
    ) => {
      setIsSearching(true);
      setSearchError(null);
      try {
        const results = await searchAccessiblePlaces({
          lat: targetOrigin.lat,
          lng: targetOrigin.lng,
          category,
          radiusMeters,
          query: queryStr,
          openNow,
        });
        setPlaces(results);
        const catLabel = t.tracker.categories[category].label;
        announceToScreenReader(
          language === "hi"
            ? `${catLabel} में ${results.length} नज़दीकी स्थान मिले।`
            : `Found ${results.length} nearby places in ${catLabel}.`
        );
      } catch (err: any) {
        setSearchError(
          err?.message ||
            (language === "hi"
              ? "नज़दीकी सुविधाएँ लोड नहीं हो सकीं।"
              : "Could not load nearby facilities.")
        );
        setPlaces([]);
      } finally {
        setIsSearching(false);
      }
    },
    [language, t]
  );

  useEffect(() => {
    if (origin) {
      runPlacesSearch(
        origin,
        selectedCategory,
        filters.maxDistanceMeters,
        keywordQuery,
        filters.openNowOnly
      );
    }
  }, [origin, selectedCategory, filters.maxDistanceMeters, filters.openNowOnly, runPlacesSearch]);

  const handleUseCurrentLocation = () => {
    triggerHaptic(30);
    playEarcon("tap");

    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setPermissionState("error");
      setLocationError(
        language === "hi"
          ? "इस ब्राउज़र में स्थान सेवा उपलब्ध नहीं है। कृपया नीचे अपना शहर या पता लिखें।"
          : "Geolocation is not supported in this browser. Please enter your city or address below."
      );
      return;
    }

    setPermissionState("requesting");
    setLocationError(null);

    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        setPermissionState("granted");
        setLocationSource("gps");
        playEarcon("success");

        try {
          const geo = await reverseGeocodeLocation(lat, lng);
          setOrigin(geo);
          announceToScreenReader(
            language === "hi"
              ? `${geo.formattedAddress} के पास स्थान मिल गया।`
              : `Location found near ${geo.formattedAddress}`
          );
        } catch {
          setOrigin({
            lat,
            lng,
            formattedAddress: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
          });
        }
      },
      (err) => {
        setPermissionState(err.code === err.PERMISSION_DENIED ? "denied" : "error");
        setLocationError(
          err.code === err.PERMISSION_DENIED
            ? language === "hi"
              ? "स्थान की अनुमति अस्वीकार की गई। आप नीचे कोई भी शहर, इलाका या सड़क का पता खोज सकते हैं।"
              : "Location access was declined. You can search any city, neighbourhood, or street address below."
            : language === "hi"
            ? "अभी आपकी जीपीएस स्थिति पता नहीं चल सकी। कृपया नीचे शहर या पता लिखें।"
            : "Unable to determine your GPS position right now. Please enter a city or address below."
        );
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 60000 }
    );
  };

  const handleManualAddressSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const q = manualAddressInput.trim();
    if (!q) return;

    triggerHaptic(25);
    playEarcon("tap");
    setIsGeocoding(true);
    setLocationError(null);

    try {
      const geo = await geocodeLocation(q);
      setOrigin(geo);
      setLocationSource("manual");
      setSelectedPlace(null);
      setActiveRoute(null);
      playEarcon("success");
      announceToScreenReader(
        language === "hi"
          ? `${geo.formattedAddress} के पास सुगम स्थान खोजे जा रहे हैं।`
          : `Searching accessible facilities near ${geo.formattedAddress}`
      );
    } catch (err: any) {
      setLocationError(
        err?.message ||
          (language === "hi"
            ? "यह शहर या पता नहीं मिल सका। कृपया फिर से प्रयास करें।"
            : "Could not find that city or address. Please try again.")
      );
    } finally {
      setIsGeocoding(false);
    }
  };

  const filteredPlaces = useMemo(() => {
    const qLower = keywordQuery.trim().toLowerCase();

    const list = places.filter((p) => {
      if (p.distanceMeters > filters.maxDistanceMeters * 1.5) return false;
      if (filters.openNowOnly && p.isOpenNow !== true) return false;

      if (filters.verifiedOnly && p.verificationStatus === "unverified") {
        return false;
      }

      if (
        filters.wheelchairAccessible &&
        p.accessibilityOptions.wheelchairAccessibleEntrance !== true &&
        p.washroomFeatures.wheelchairAccessibleEntrance !== "verified_yes" &&
        p.accessibilityOptions.wheelchairAccessibleRestroom !== true &&
        p.accessibilityOptions.wheelchairAccessibleParking !== true
      ) {
        return false;
      }

      if (
        filters.stepFreeEntrance &&
        p.washroomFeatures.stepFreeAccess !== "verified_yes" &&
        p.washroomFeatures.wheelchairAccessibleEntrance !== "verified_yes"
      ) {
        return false;
      }

      if (filters.grabBars && p.washroomFeatures.grabBars !== "verified_yes") {
        return false;
      }

      if (
        filters.accessibleStall &&
        p.washroomFeatures.wheelchairAccessibleStall !== "verified_yes" &&
        p.accessibilityOptions.wheelchairAccessibleRestroom !== true
      ) {
        return false;
      }

      if (qLower) {
        const hay = `${p.name} ${p.formattedAddress} ${p.primaryTypeDisplayName || ""}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }

      return true;
    });

    list.sort((a, b) => {
      if (sortBy === "completeness") {
        if (b.accessibilityCompletenessScore !== a.accessibilityCompletenessScore) {
          return b.accessibilityCompletenessScore - a.accessibilityCompletenessScore;
        }
        return a.distanceMeters - b.distanceMeters;
      }
      if (sortBy === "rating") {
        const rA = a.rating ?? -1;
        const rB = b.rating ?? -1;
        if (rB !== rA) return rB - rA;
        return a.distanceMeters - b.distanceMeters;
      }
      return a.distanceMeters - b.distanceMeters;
    });

    return list;
  }, [places, filters, sortBy, keywordQuery]);

  const handleSelectPlace = async (place: AccessiblePlace) => {
    triggerHaptic(25);
    playEarcon("tap");
    setSelectedPlace(place);
    setActiveRoute(null);
    setRouteError(null);
    setShowOpeningHours(false);
    setShowReportForm(false);
    setReportFeedback(null);
    setReportNote("");
    setReportFeatures({});

    if (!origin) return;
    setIsLoadingDetails(true);
    try {
      const detailed = await getPlaceDetails(
        place.id,
        origin.lat,
        origin.lng,
        selectedCategory
      );
      setSelectedPlace(detailed);
      setPlaces((prev) => prev.map((item) => (item.id === detailed.id ? detailed : item)));
    } catch {
      // Keep summary data
    } finally {
      setIsLoadingDetails(false);
    }
  };

  const handleComputeDirections = async (modeOverride?: RouteTravelMode) => {
    if (!origin || !selectedPlace) return;
    const modeToUse = modeOverride || travelMode;
    setTravelMode(modeToUse);
    setIsComputingRoute(true);
    setRouteError(null);
    triggerHaptic(30);
    playEarcon("navigate");

    try {
      const route = await computeAccessibleRoute({
        origin: { lat: origin.lat, lng: origin.lng },
        destination: selectedPlace.location,
        travelMode: modeToUse,
      });
      setActiveRoute(route);
      const modeLabel =
        modeToUse === "WALK"
          ? t.tracker.modeWalk
          : modeToUse === "TRANSIT"
          ? t.tracker.modeTransit
          : t.tracker.modeDrive;
      announceToScreenReader(
        language === "hi"
          ? `${modeLabel} मार्ग तैयार है: ${formatDistance(route.distanceMeters, language)}, लगभग ${route.durationText}।`
          : `${modeLabel.toLowerCase()} directions ready: ${formatDistance(route.distanceMeters, language)}, about ${route.durationText}.`
      );
    } catch (err: any) {
      setRouteError(
        err?.message ||
          (language === "hi"
            ? "इस यात्रा माध्यम के लिए मार्ग नहीं निकाला जा सका।"
            : "Could not calculate directions for this travel mode.")
      );
      setActiveRoute(null);
    } finally {
      setIsComputingRoute(false);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPlace) return;

    setIsSubmittingReport(true);
    setReportFeedback(null);

    try {
      await submitAccessibilityReport({
        placeId: selectedPlace.id,
        placeName: selectedPlace.name,
        reportType,
        note: reportNote,
        features: reportFeatures,
      });

      const refreshed = await getPlaceDetails(
        selectedPlace.id,
        origin?.lat,
        origin?.lng,
        selectedCategory
      );
      setSelectedPlace(refreshed);
      setPlaces((prev) => prev.map((p) => (p.id === refreshed.id ? refreshed : p)));

      setShowReportForm(false);
      setReportNote("");
      setReportFeatures({});
      setReportFeedback(t.tracker.reportSubmittedMsg);
      playEarcon("success");
    } catch (err: any) {
      setReportFeedback(
        err?.message ||
          (language === "hi" ? "रिपोर्ट भेजी नहीं जा सकी।" : "Could not submit report.")
      );
    } finally {
      setIsSubmittingReport(false);
    }
  };

  const handleModerateReport = async (
    reportId: string,
    decision: "verified" | "rejected"
  ) => {
    if (!selectedPlace) return;
    setModeratingReportId(reportId);
    try {
      await moderateAccessibilityReport(reportId, decision);
      const refreshed = await getPlaceDetails(
        selectedPlace.id,
        origin?.lat,
        origin?.lng,
        selectedCategory
      );
      setSelectedPlace(refreshed);
      setPlaces((prev) => prev.map((p) => (p.id === refreshed.id ? refreshed : p)));
      playEarcon("confirm");
    } catch (err: any) {
      setReportFeedback(
        err?.message ||
          (language === "hi"
            ? "समीक्षा स्थिति अपडेट नहीं हो सकी।"
            : "Could not update moderation status.")
      );
    } finally {
      setModeratingReportId(null);
    }
  };

  const handleReadPlaceAloud = (place: AccessiblePlace) => {
    triggerHaptic(25);
    const dist = formatDistance(place.distanceMeters, language);
    const statusText = t.tracker.badges[place.verificationStatus];
    if (language === "hi") {
      const openText =
        place.isOpenNow === true
          ? "फ़िलहाल खुला है।"
          : place.isOpenNow === false
          ? "फ़िलहाल बंद है।"
          : "खुलने का समय सुनिश्चित नहीं है।";
      const summary = `${place.name}। यह ${dist} दूर ${place.formattedAddress} पर स्थित है। ${openText} सत्यापन स्थिति: ${statusText}।`;
      speakText(summary, settings.speechSpeed || 1.0);
    } else {
      const openText =
        place.isOpenNow === true
          ? "Currently open."
          : place.isOpenNow === false
          ? "Currently closed."
          : "Opening hours not confirmed.";
      const summary = `${place.name}. Located ${dist} away at ${place.formattedAddress}. ${openText} Verification status: ${statusText}.`;
      speakText(summary, settings.speechSpeed || 1.0);
    }
  };

  const toggleReportFeatureCycle = (key: keyof WashroomAccessibilityFeatures) => {
    setReportFeatures((prev) => {
      const curr = prev[key];
      const next: AccessibilityFeatureStatus | undefined =
        curr === "verified_yes"
          ? "verified_no"
          : curr === "verified_no"
          ? undefined
          : "verified_yes";
      const copy = { ...prev };
      if (next === undefined) {
        delete copy[key];
      } else {
        copy[key] = next;
      }
      return copy;
    });
  };

  const renderVerificationBadge = (place: AccessiblePlace) => {
    if (place.verificationStatus === "google_verified") {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-text)]">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          {t.tracker.badges.google_verified}
        </span>
      );
    }
    if (place.verificationStatus === "community_verified") {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-text)]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          {t.tracker.badges.community_verified}
        </span>
      );
    }
    if (place.verificationStatus === "community_pending") {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--warning-text)]">
          <Clock className="h-3.5 w-3.5 shrink-0" />
          {t.tracker.badges.community_pending}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
        <HelpCircle className="h-3.5 w-3.5 shrink-0" />
        {t.tracker.badges.unverified}
      </span>
    );
  };

  const renderFeatureStatusLabel = (status: AccessibilityFeatureStatus) => {
    if (status === "verified_yes") {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent-text)]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          {t.tracker.verifiedYes}
        </span>
      );
    }
    if (status === "verified_no") {
      return (
        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--danger-text)]">
          <XCircle className="h-3.5 w-3.5 shrink-0" />
          {t.tracker.reportedNo}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--text-muted)]">
        <HelpCircle className="h-3.5 w-3.5 shrink-0" />
        {t.tracker.unverified}
      </span>
    );
  };

  const isFocusMode = settings.focusMode;

  return (
    <div id="accessibility-tracker-container" className="flex flex-col gap-5 pb-16">
      {/* Top Location & Search Header Card */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-5 sm:p-6 transition-colors">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--accent-fg)]">
              <MapPin className="h-6 w-6" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--accent-text)]">
                  {t.tracker.eyebrow}
                </span>
                {origin && (
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    · {locationSource === "gps" ? t.tracker.gpsSource : t.tracker.manualSource}:{" "}
                    <strong className="text-[var(--text-primary)]">
                      {origin.formattedAddress}
                    </strong>
                  </span>
                )}
              </div>
              <h2 className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tracking-tight mt-0.5">
                {t.tracker.heading}
              </h2>
              {!isFocusMode && (
                <p className="text-xs sm:text-sm text-[var(--text-secondary)] mt-1 max-w-2xl">
                  {t.tracker.subtitle}
                </p>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              id="tracker-use-location-btn"
              onClick={handleUseCurrentLocation}
              disabled={permissionState === "requesting"}
              className="touch-target flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] active:scale-97 transition-colors disabled:opacity-60 whitespace-normal text-center leading-tight"
            >
              <LocateFixed className="h-4 w-4 shrink-0" />
              <span>
                {permissionState === "requesting"
                  ? t.tracker.locating
                  : origin && locationSource === "gps"
                  ? t.tracker.refreshGps
                  : t.tracker.useLocation}
              </span>
            </button>
          </div>
        </div>

        {/* Manual Area / City / Street Search Bar */}
        <form
          onSubmit={handleManualAddressSubmit}
          className="mt-4 flex flex-col sm:flex-row gap-2.5"
        >
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-muted)]" />
            <input
              id="tracker-manual-location-input"
              type="text"
              value={manualAddressInput}
              onChange={(e) => setManualAddressInput(e.target.value)}
              placeholder={t.tracker.searchPlaceholder}
              aria-label={t.tracker.enterManual}
              className="touch-target w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] pl-10 pr-4 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-border)] focus:outline-none"
            />
          </div>
          <button
            id="tracker-search-area-btn"
            type="submit"
            disabled={isGeocoding || !manualAddressInput.trim()}
            className="touch-target flex items-center justify-center gap-2 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-surface)] px-5 py-2.5 text-sm font-bold text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] transition-colors disabled:opacity-50 whitespace-normal text-center leading-tight"
          >
            <Compass className="h-4 w-4" />
            <span>{isGeocoding ? t.tracker.findingArea : t.tracker.searchArea}</span>
          </button>
        </form>

        {locationError && (
          <div
            role="status"
            className="mt-3 flex items-start gap-2.5 rounded-xl border border-[var(--warning-border)] bg-[var(--warning-surface)] p-3 text-xs sm:text-sm text-[var(--warning-text)]"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{locationError}</span>
          </div>
        )}

        {/* Facility Category Selector */}
        <div className="mt-5">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-xs font-bold uppercase tracking-wider text-[var(--text-muted)]">
              {t.tracker.selectCategory}
            </span>
            {selectedCategory === "washrooms" && (
              <span className="text-xs font-semibold text-[var(--accent-text)]">
                {t.tracker.primaryWashroomsBadge}
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {facilityCategories.map((cat) => {
              const Icon = cat.icon;
              const isActive = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  id={`tracker-cat-${cat.id}`}
                  onClick={() => {
                    triggerHaptic(20);
                    playEarcon("tap");
                    setSelectedCategory(cat.id);
                    setSelectedPlace(null);
                    setActiveRoute(null);
                  }}
                  className={`touch-target flex flex-col items-start gap-1.5 rounded-xl border p-3 text-left transition-colors ${
                    isActive
                      ? "border-[var(--accent-border)] bg-[var(--accent-surface)] text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent-border)]"
                  }`}
                >
                  <div
                    className={`flex h-8 w-8 items-center justify-center rounded-lg ${
                      isActive
                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                        : "bg-[var(--bg-card)] text-[var(--text-secondary)] border border-[var(--border-subtle)]"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                  </div>
                  <span className="text-xs sm:text-sm font-bold leading-tight text-[var(--text-primary)]">
                    {cat.shortLabel}
                  </span>
                  <span className="text-[11px] text-[var(--text-secondary)] leading-snug line-clamp-2 hidden sm:block">
                    {cat.description}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Pre-Location Onboarding Prompt */}
      {!origin && (
        <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 sm:p-8 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-xl border border-[var(--accent-border)] bg-[var(--accent-surface)] text-[var(--accent-text)]">
            <LocateFixed className="h-7 w-7" />
          </div>
          <h3 className="mt-4 text-lg sm:text-xl font-bold text-[var(--text-primary)]">
            {t.tracker.onboardingTitle}
          </h3>
          <p className="mx-auto mt-2 max-w-lg text-sm text-[var(--text-secondary)]">
            {t.tracker.onboardingDesc}
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={handleUseCurrentLocation}
              className="touch-target flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-5 py-3 text-sm font-bold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors whitespace-normal text-center leading-tight"
            >
              <LocateFixed className="h-4 w-4 shrink-0" />
              <span>{t.tracker.allowLocation}</span>
            </button>
            <button
              onClick={() => {
                const input = document.getElementById("tracker-manual-location-input");
                input?.focus();
              }}
              className="touch-target flex items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-5 py-3 text-sm font-bold text-[var(--text-primary)] hover:border-[var(--accent-border)] transition-colors whitespace-normal text-center leading-tight"
            >
              <Search className="h-4 w-4 shrink-0" />
              <span>{t.tracker.enterManual}</span>
            </button>
          </div>
        </section>
      )}

      {/* Active Search Controls, Filters, Map + List & Detail Inspector */}
      {origin && (
        <>
          <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex w-full sm:flex-1 sm:min-w-[220px] min-w-0 items-center gap-2">
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--text-muted)]" />
                  <input
                    id="tracker-keyword-filter-input"
                    type="text"
                    value={keywordQuery}
                    onChange={(e) => setKeywordQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && origin) {
                        runPlacesSearch(
                          origin,
                          selectedCategory,
                          filters.maxDistanceMeters,
                          keywordQuery,
                          filters.openNowOnly
                        );
                      }
                    }}
                    placeholder={`${t.tracker.filterKeywordPrefix} ${
                      facilityCategories.find((c) => c.id === selectedCategory)?.label || ""
                    } ${t.tracker.filterKeywordSuffix}`}
                    aria-label={t.tracker.filterKeywordSuffix}
                    className="touch-target w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] pl-9 pr-3 py-2 text-xs sm:text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent-border)] focus:outline-none"
                  />
                </div>
                <button
                  onClick={() =>
                    origin &&
                    runPlacesSearch(
                      origin,
                      selectedCategory,
                      filters.maxDistanceMeters,
                      keywordQuery,
                      filters.openNowOnly
                    )
                  }
                  className="touch-target rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2 text-xs sm:text-sm font-bold text-[var(--text-primary)] hover:border-[var(--accent-border)]"
                >
                  {t.common.apply}
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                  <span>{t.tracker.radius}</span>
                  <select
                    aria-label={t.tracker.radius}
                    value={filters.maxDistanceMeters}
                    onChange={(e) =>
                      setFilters((prev) => ({
                        ...prev,
                        maxDistanceMeters: Number(e.target.value),
                      }))
                    }
                    className="touch-target rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-2 text-xs font-bold text-[var(--text-primary)]"
                  >
                    <option value={1000}>{formatDistance(1000, language)}</option>
                    <option value={3000}>{formatDistance(3000, language)}</option>
                    <option value={5000}>{formatDistance(5000, language)}</option>
                    <option value={10000}>{formatDistance(10000, language)}</option>
                  </select>
                </label>

                <label className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                  <span>{t.tracker.sort}</span>
                  <select
                    aria-label={t.tracker.sort}
                    value={sortBy}
                    onChange={(e) => setSortBy(e.target.value as TrackerSortBy)}
                    className="touch-target rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-2 text-xs font-bold text-[var(--text-primary)]"
                  >
                    <option value="nearest">{t.tracker.sortNearest}</option>
                    <option value="completeness">{t.tracker.sortCompleteness}</option>
                    <option value="rating">{t.tracker.sortRating}</option>
                  </select>
                </label>

                <button
                  id="tracker-toggle-filters-btn"
                  onClick={() => setShowFilters((v) => !v)}
                  className={`touch-target flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition-colors whitespace-normal text-center leading-tight ${
                    showFilters
                      ? "border-[var(--accent-border)] bg-[var(--accent-surface)] text-[var(--accent-text)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>{t.tracker.filtersBtn}</span>
                </button>

                <div className="flex lg:hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5">
                  {(
                    [
                      { id: "split", label: t.tracker.viewBoth },
                      { id: "list", label: t.tracker.viewList },
                      { id: "map", label: t.tracker.viewMap },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      onClick={() => setMobileViewMode(m.id)}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-bold ${
                        mobileViewMode === m.id
                          ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                          : "text-[var(--text-secondary)]"
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {showFilters && (
              <div className="mt-3 pt-3 border-t border-[var(--border-subtle)] flex flex-wrap gap-2">
                {(
                  [
                    { key: "wheelchairAccessible", label: t.tracker.filterPills.wheelchairAccessible },
                    { key: "stepFreeEntrance", label: t.tracker.filterPills.stepFreeEntrance },
                    { key: "grabBars", label: t.tracker.filterPills.grabBars },
                    { key: "accessibleStall", label: t.tracker.filterPills.accessibleStall },
                    { key: "verifiedOnly", label: t.tracker.filterPills.verifiedOnly },
                    { key: "openNowOnly", label: t.tracker.filterPills.openNowOnly },
                  ] as Array<{ key: keyof TrackerFilters; label: string }>
                ).map((item) => {
                  const active = Boolean(filters[item.key]);
                  return (
                    <button
                      key={item.key}
                      onClick={() =>
                        setFilters((prev) => ({ ...prev, [item.key]: !prev[item.key] }))
                      }
                      className={`touch-target flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition-colors ${
                        active
                          ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent-border)]"
                      }`}
                    >
                      <Filter className="h-3 w-3" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Split View: Facility List (Left) & Google Map (Right) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div
              className={`lg:col-span-5 flex flex-col gap-3 ${
                mobileViewMode === "map" ? "hidden lg:flex" : "flex"
              }`}
            >
              <div className="flex items-center justify-between px-1">
                <span className="text-xs font-bold uppercase tracking-wider text-[var(--text-secondary)] tabular-nums">
                  {isSearching
                    ? t.tracker.searchingMaps
                    : `${filteredPlaces.length} ${
                        filteredPlaces.length === 1
                          ? t.tracker.facilitySingular
                          : t.tracker.facilityPlural
                      }`}
                </span>
                {selectedPlace && (
                  <button
                    onClick={() => {
                      setSelectedPlace(null);
                      setActiveRoute(null);
                    }}
                    className="text-xs font-bold text-[var(--accent-text)] hover:underline"
                  >
                    {t.tracker.clearSelection}
                  </button>
                )}
              </div>

              {searchError && (
                <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-surface)] p-4 text-sm text-[var(--danger-text)]">
                  {searchError}
                </div>
              )}

              {!isSearching && !searchError && filteredPlaces.length === 0 && (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-6 text-center">
                  <p className="text-sm font-bold text-[var(--text-primary)]">
                    {t.tracker.noResultsTitle} {formatDistance(filters.maxDistanceMeters, language)}.
                  </p>
                  <p className="mt-1 text-xs text-[var(--text-secondary)]">
                    {t.tracker.noResultsHint}
                  </p>
                </div>
              )}

              <div className="flex flex-col gap-3 lg:max-h-[580px] lg:overflow-y-auto lg:pr-1">
                {filteredPlaces.map((place, index) => {
                  const isSelected = selectedPlace?.id === place.id;
                  return (
                    <article
                      key={place.id}
                      onMouseEnter={() => setHoveredPlaceId(place.id)}
                      onMouseLeave={() => setHoveredPlaceId(null)}
                      className={`rounded-2xl border p-4 transition-colors cursor-pointer ${
                        isSelected
                          ? "border-[var(--accent)] bg-[var(--accent-surface)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--accent-border)]"
                      }`}
                      onClick={() => handleSelectPlace(place)}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-3">
                          <span
                            className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold tabular-nums ${
                              isSelected
                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-subtle)]"
                            }`}
                          >
                            {index + 1}
                          </span>
                          <div>
                            <h3 className="text-sm sm:text-base font-bold text-[var(--text-primary)] leading-snug">
                              {place.name}
                            </h3>
                            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                              {place.shortFormattedAddress || place.formattedAddress}
                            </p>
                          </div>
                        </div>

                        <span className="shrink-0 text-xs font-bold text-[var(--accent-text)] tabular-nums">
                          {formatDistance(place.distanceMeters, language)}
                        </span>
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-secondary)]">
                        {place.primaryTypeDisplayName && (
                          <span>{place.primaryTypeDisplayName}</span>
                        )}
                        {place.isOpenNow !== null && place.isOpenNow !== undefined && (
                          <>
                            <span>·</span>
                            <span
                              className={
                                place.isOpenNow
                                  ? "font-semibold text-[var(--accent-text)]"
                                  : "font-semibold text-[var(--danger-text)]"
                              }
                            >
                              {place.isOpenNow ? t.tracker.openNow : t.tracker.closed}
                            </span>
                          </>
                        )}
                        {typeof place.rating === "number" && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                              {place.rating.toFixed(1)}
                              {place.userRatingCount ? ` (${place.userRatingCount})` : ""}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 pt-2.5 border-t border-[var(--border-subtle)]">
                        {renderVerificationBadge(place)}

                        <span className="text-xs font-bold text-[var(--accent-text)]">
                          {t.tracker.viewDetails}
                        </span>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>

            {/* Interactive Google Map Column (Kept visually clear & geographically legible) */}
            <div
              className={`lg:col-span-7 flex flex-col gap-4 ${
                mobileViewMode === "list" ? "hidden lg:flex" : "flex"
              }`}
            >
              <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)]">
                {!MAPS_API_KEY ? (
                  <div className="flex h-[300px] sm:h-[380px] flex-col items-center justify-center p-6 text-center">
                    <MapIcon className="h-10 w-10 text-[var(--text-muted)] mb-3" />
                    <h3 className="text-base font-bold text-[var(--text-primary)]">
                      {t.tracker.mapUnavailableTitle}
                    </h3>
                    <p className="mt-1 max-w-md text-xs sm:text-sm text-[var(--text-secondary)]">
                      {t.tracker.mapUnavailableDesc}
                    </p>
                  </div>
                ) : (
                  <div className="h-[300px] sm:h-[440px] lg:h-[580px] w-full relative">
                    <APIProvider apiKey={MAPS_API_KEY}>
                      <GoogleMap
                        mapId="DEMO_MAP_ID"
                        internalUsageAttributionIds={GMP_ATTRIBUTION_IDS}
                        defaultCenter={{ lat: origin.lat, lng: origin.lng }}
                        defaultZoom={14}
                        gestureHandling="greedy"
                        streetViewControl={false}
                        mapTypeControl={false}
                        fullscreenControl={true}
                        style={{ width: "100%", height: "100%" }}
                      >
                        <MapController
                          origin={origin}
                          places={filteredPlaces}
                          selectedPlace={selectedPlace}
                          activeRoute={activeRoute}
                        />

                        {/* User Origin Pin */}
                        <AdvancedMarker
                          position={{ lat: origin.lat, lng: origin.lng }}
                          title={`Starting location: ${origin.formattedAddress}`}
                          zIndex={120}
                        >
                          <div className="flex flex-col items-center">
                            <div className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-white bg-[#19343A] text-white shadow-md">
                              <div className="h-2.5 w-2.5 rounded-full bg-[#BBDCCE]" />
                            </div>
                          </div>
                        </AdvancedMarker>

                        {/* Facility Pins */}
                        {filteredPlaces.map((place, index) => {
                          const isSelected = selectedPlace?.id === place.id;
                          const isHovered = hoveredPlaceId === place.id;
                          const isVerified =
                            place.verificationStatus === "google_verified" ||
                            place.verificationStatus === "community_verified";

                          return (
                            <AdvancedMarker
                              key={place.id}
                              position={place.location}
                              title={place.name}
                              zIndex={isSelected ? 100 : isHovered ? 80 : 20}
                              onClick={() => handleSelectPlace(place)}
                            >
                              <button
                                type="button"
                                aria-label={`${index + 1}: ${place.name}`}
                                className={`flex h-8 min-w-8 px-1.5 items-center justify-center rounded-xl border-2 text-xs font-extrabold shadow-md transition-transform tabular-nums ${
                                  isSelected
                                    ? "scale-115 bg-[#397B70] text-white border-[#BBDCCE] shadow-md"
                                    : isVerified
                                    ? "bg-[#19343A] text-white border-[#397B70] hover:scale-105"
                                    : "bg-[#53676A] text-white border-white/90 hover:scale-105"
                                }`}
                              >
                                {index + 1}
                              </button>
                            </AdvancedMarker>
                          );
                        })}
                      </GoogleMap>
                    </APIProvider>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Selected Facility Detailed Inspector */}
          {selectedPlace && (
            <section
              id="tracker-facility-detail-panel"
              className="rounded-2xl border border-[var(--accent-border)] bg-[var(--bg-card)] p-5 sm:p-7"
            >
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-5 border-b border-[var(--border-subtle)]">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-secondary)]">
                    {renderVerificationBadge(selectedPlace)}
                    {selectedPlace.lastUpdated && (
                      <>
                        <span>·</span>
                        <span>
                          {t.tracker.communityVerifiedOn}{" "}
                          {new Date(selectedPlace.lastUpdated).toLocaleDateString(
                            language === "hi" ? "hi-IN" : undefined
                          )}
                        </span>
                      </>
                    )}
                    {isLoadingDetails && (
                      <>
                        <span>·</span>
                        <span>{t.tracker.refreshingDetails}</span>
                      </>
                    )}
                  </div>

                  <h3 className="mt-1.5 text-xl sm:text-2xl font-bold text-[var(--text-primary)]">
                    {selectedPlace.name}
                  </h3>

                  <p className="mt-1 text-sm text-[var(--text-secondary)]">
                    {selectedPlace.formattedAddress} ·{" "}
                    <strong className="text-[var(--accent-text)] tabular-nums">
                      {formatDistance(selectedPlace.distanceMeters, language)} {t.tracker.away}
                    </strong>
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-3 text-xs sm:text-sm">
                    {selectedPlace.isOpenNow !== null && selectedPlace.isOpenNow !== undefined && (
                      <span
                        className={`font-bold ${
                          selectedPlace.isOpenNow
                            ? "text-[var(--accent-text)]"
                            : "text-[var(--danger-text)]"
                        }`}
                      >
                        {selectedPlace.isOpenNow ? t.tracker.openNowCaps : t.tracker.currentlyClosed}
                      </span>
                    )}

                    {selectedPlace.weekdayDescriptions &&
                      selectedPlace.weekdayDescriptions.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setShowOpeningHours((v) => !v)}
                          className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)] hover:text-[var(--accent-text)]"
                        >
                          <Clock className="h-3.5 w-3.5" />
                          <span>{t.tracker.hours}</span>
                          {showOpeningHours ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}

                    {selectedPlace.nationalPhoneNumber && (
                      <a
                        href={`tel:${selectedPlace.nationalPhoneNumber}`}
                        className="inline-flex items-center gap-1 font-semibold text-[var(--accent-text)] hover:underline"
                      >
                        <Phone className="h-3.5 w-3.5" />
                        <span>{selectedPlace.nationalPhoneNumber}</span>
                      </a>
                    )}

                    {selectedPlace.websiteUri && (
                      <a
                        href={selectedPlace.websiteUri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-[var(--accent-text)] hover:underline"
                      >
                        <Globe className="h-3.5 w-3.5" />
                        <span>{t.tracker.website}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}

                    {selectedPlace.googleMapsUri && (
                      <a
                        href={selectedPlace.googleMapsUri}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-[var(--accent-text)] hover:underline"
                      >
                        <MapPin className="h-3.5 w-3.5" />
                        <span>{t.tracker.openInMaps}</span>
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {showOpeningHours && selectedPlace.weekdayDescriptions && (
                    <ul className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3 text-xs text-[var(--text-primary)]">
                      {selectedPlace.weekdayDescriptions.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleReadPlaceAloud(selectedPlace)}
                    className="touch-target flex items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-2 text-xs font-bold text-[var(--text-primary)] hover:border-[var(--accent-border)] whitespace-normal text-center leading-tight"
                  >
                    <Volume2 className="h-4 w-4 shrink-0 text-[var(--accent-text)]" />
                    <span>{t.tracker.readAloud}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPlace(null);
                      setActiveRoute(null);
                    }}
                    aria-label={t.common.close}
                    className="touch-target flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="mt-5 grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Left: Honest Accessibility & Washroom Checklist */}
                <div className="flex flex-col gap-4">
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4">
                    <div className="flex items-center justify-between gap-2 mb-3">
                      <h4 className="text-sm font-bold text-[var(--text-primary)]">
                        {t.tracker.checklistHeading}
                      </h4>
                      <span className="text-xs font-bold text-[var(--text-secondary)] tabular-nums">
                        {selectedPlace.accessibilityCompletenessScore}
                        {t.tracker.verifiedScoreSuffix}
                      </span>
                    </div>

                    <div className="mb-3 flex flex-wrap gap-3 text-xs text-[var(--text-secondary)]">
                      <span>
                        {t.tracker.parkingLabel}{" "}
                        <strong className="text-[var(--text-primary)]">
                          {selectedPlace.accessibilityOptions.wheelchairAccessibleParking === true
                            ? t.tracker.accessible
                            : selectedPlace.accessibilityOptions.wheelchairAccessibleParking ===
                              false
                            ? t.tracker.notAccessible
                            : t.tracker.unverified}
                        </strong>
                      </span>
                      <span>·</span>
                      <span>
                        {t.tracker.seatingLabel}{" "}
                        <strong className="text-[var(--text-primary)]">
                          {selectedPlace.accessibilityOptions.wheelchairAccessibleSeating === true
                            ? t.tracker.accessible
                            : selectedPlace.accessibilityOptions.wheelchairAccessibleSeating ===
                              false
                            ? t.tracker.notAccessible
                            : t.tracker.unverified}
                        </strong>
                      </span>
                    </div>

                    <div className="divide-y divide-[var(--border-subtle)]">
                      {washroomChecklistLabels.map((item) => (
                        <div
                          key={item.key}
                          className="flex items-center justify-between gap-2 py-2 text-xs sm:text-sm"
                        >
                          <span className="min-w-0 font-medium text-[var(--text-primary)]">
                            {item.label}
                          </span>
                          {renderFeatureStatusLabel(selectedPlace.washroomFeatures[item.key])}
                        </div>
                      ))}
                    </div>

                    <p className="mt-3 text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {t.tracker.checklistDisclaimer}
                    </p>
                  </div>

                  {/* Community Reporting & Moderation Section */}
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <h4 className="text-sm font-bold text-[var(--text-primary)]">
                          {t.tracker.reportsHeading}
                        </h4>
                        <p className="text-xs text-[var(--text-secondary)]">
                          {t.tracker.reportsSubtitle}
                        </p>
                      </div>
                      <button
                        id="tracker-open-report-btn"
                        type="button"
                        onClick={() => setShowReportForm((v) => !v)}
                        className="touch-target shrink-0 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-surface)] px-3 py-2 text-xs font-bold text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)] transition-colors whitespace-normal text-center leading-tight"
                      >
                        {showReportForm ? t.tracker.cancelReport : t.tracker.reportUpdate}
                      </button>
                    </div>

                    {reportFeedback && (
                      <div className="mt-3 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-surface)] p-3 text-xs font-semibold text-[var(--accent-text)]">
                        {reportFeedback}
                      </div>
                    )}

                    {showReportForm && (
                      <form onSubmit={handleSubmitReport} className="mt-4 flex flex-col gap-3">
                        <div>
                          <label className="block text-xs font-bold text-[var(--text-primary)] mb-1">
                            {t.tracker.reportTypeLabel}
                          </label>
                          <select
                            value={reportType}
                            onChange={(e) =>
                              setReportType(e.target.value as CommunityReportType)
                            }
                            className="touch-target w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3 py-2 text-xs sm:text-sm text-[var(--text-primary)]"
                          >
                            <option value="feature_update">
                              {t.tracker.reportTypes.feature_update}
                            </option>
                            <option value="not_accessible">
                              {t.tracker.reportTypes.not_accessible}
                            </option>
                            <option value="temporarily_closed">
                              {t.tracker.reportTypes.temporarily_closed}
                            </option>
                            <option value="incorrect_info">
                              {t.tracker.reportTypes.incorrect_info}
                            </option>
                          </select>
                        </div>

                        {reportType === "feature_update" && (
                          <div>
                            <span className="block text-xs font-bold text-[var(--text-primary)] mb-1.5">
                              {t.tracker.tapFeaturesPrompt}
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {washroomChecklistLabels.map((item) => {
                                const val = reportFeatures[item.key];
                                return (
                                  <button
                                    key={item.key}
                                    type="button"
                                    onClick={() => toggleReportFeatureCycle(item.key)}
                                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                                      val === "verified_yes"
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : val === "verified_no"
                                        ? "border-[var(--danger)] bg-[var(--danger)] text-white"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-secondary)]"
                                    }`}
                                  >
                                    {val === "verified_yes"
                                      ? "✓ "
                                      : val === "verified_no"
                                      ? "✕ "
                                      : ""}
                                    {item.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        <div>
                          <label className="block text-xs font-bold text-[var(--text-primary)] mb-1">
                            {t.tracker.detailsLabel}
                          </label>
                          <textarea
                            rows={2}
                            value={reportNote}
                            onChange={(e) => setReportNote(e.target.value)}
                            placeholder={t.tracker.detailsPlaceholder}
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-2.5 text-xs sm:text-sm text-[var(--text-primary)]"
                          />
                        </div>

                        <button
                          type="submit"
                          disabled={isSubmittingReport}
                          className="touch-target rounded-xl bg-[var(--accent)] px-4 py-2.5 text-xs sm:text-sm font-bold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] disabled:opacity-60"
                        >
                          {isSubmittingReport ? t.tracker.submitting : t.tracker.submitReport}
                        </button>
                      </form>
                    )}

                    {selectedPlace.reports && selectedPlace.reports.length > 0 && (
                      <div className="mt-4 pt-3 border-t border-[var(--border-subtle)] flex flex-col gap-2.5">
                        {selectedPlace.reports.slice(0, 4).map((rep) => (
                          <div
                            key={rep.id}
                            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-bold text-[var(--text-primary)]">
                                {t.tracker.reportTypes[rep.reportType] ||
                                  rep.reportType.replace(/_/g, " ").toUpperCase()}
                              </span>
                              <span
                                className={`font-bold ${
                                  rep.moderationStatus === "verified"
                                    ? "text-[var(--accent-text)]"
                                    : rep.moderationStatus === "rejected"
                                    ? "text-[var(--danger-text)]"
                                    : "text-[var(--warning-text)]"
                                }`}
                              >
                                {rep.moderationStatus === "pending_verification"
                                  ? t.tracker.pendingVerification
                                  : rep.moderationStatus === "verified"
                                  ? t.tracker.verified
                                  : t.tracker.rejected}
                              </span>
                            </div>
                            {rep.note && (
                              <p className="mt-1 text-[var(--text-secondary)]">{rep.note}</p>
                            )}
                            {rep.moderationStatus === "pending_verification" && (
                              <div className="mt-2 flex items-center gap-2 pt-2 border-t border-[var(--border-subtle)]">
                                <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                                  {t.tracker.moderationLabel}
                                </span>
                                <button
                                  type="button"
                                  disabled={moderatingReportId === rep.id}
                                  onClick={() => handleModerateReport(rep.id, "verified")}
                                  className="rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11px] font-bold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)]"
                                >
                                  {t.tracker.verify}
                                </button>
                                <button
                                  type="button"
                                  disabled={moderatingReportId === rep.id}
                                  onClick={() => handleModerateReport(rep.id, "rejected")}
                                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11px] font-bold text-[var(--text-secondary)] hover:text-[var(--danger-text)]"
                                >
                                  {t.tracker.dismiss}
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {/* Right: Directions & Route Navigation */}
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 flex flex-col gap-4">
                  <div>
                    <h4 className="text-sm font-bold text-[var(--text-primary)]">
                      {t.tracker.directionsHeading}
                    </h4>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      {t.tracker.directionsDesc}
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: "WALK", label: t.tracker.modeWalk, icon: Footprints },
                        { id: "TRANSIT", label: t.tracker.modeTransit, icon: Bus },
                        { id: "DRIVE", label: t.tracker.modeDrive, icon: Car },
                      ] as Array<{
                        id: RouteTravelMode;
                        label: string;
                        icon: React.ComponentType<{ className?: string }>;
                      }>
                    ).map((m) => {
                      const Icon = m.icon;
                      const isActive = travelMode === m.id && activeRoute !== null;
                      return (
                        <button
                          key={m.id}
                          id={`tracker-route-mode-${m.id.toLowerCase()}`}
                          type="button"
                          onClick={() => handleComputeDirections(m.id)}
                          disabled={isComputingRoute}
                          className={`touch-target flex items-center justify-center gap-1.5 rounded-xl border py-2.5 px-2 sm:px-3 text-xs sm:text-sm font-bold transition-colors whitespace-normal text-center leading-tight ${
                            isActive
                              ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-card)] text-[var(--text-primary)] hover:border-[var(--accent-border)]"
                          }`}
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                          <span>{m.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {!activeRoute && !isComputingRoute && !routeError && (
                    <button
                      id="tracker-compute-directions-btn"
                      type="button"
                      onClick={() => handleComputeDirections(travelMode)}
                      className="touch-target flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)] py-3 px-4 text-sm font-bold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors whitespace-normal text-center leading-tight"
                    >
                      <Navigation className="h-4 w-4 shrink-0" />
                      <span>
                        {t.tracker.showDirectionsPrefix}{" "}
                        {travelMode === "WALK"
                          ? t.tracker.modeWalk
                          : travelMode === "TRANSIT"
                          ? t.tracker.modeTransit
                          : t.tracker.modeDrive}{" "}
                        {t.tracker.showDirectionsSuffix}
                      </span>
                    </button>
                  )}

                  {isComputingRoute && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] p-4 text-center text-xs font-semibold text-[var(--text-secondary)]">
                      {t.tracker.computingRoute}
                    </div>
                  )}

                  {routeError && (
                    <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-surface)] p-3 text-xs text-[var(--danger-text)]">
                      {routeError}
                    </div>
                  )}

                  {activeRoute && (
                    <div className="flex flex-col gap-3">
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--accent-border)] bg-[var(--bg-card)] p-3.5">
                        <div className="min-w-0">
                          <span className="text-xs font-bold uppercase text-[var(--accent-text)]">
                            {activeRoute.travelMode === "WALK"
                              ? t.tracker.modeWalk
                              : activeRoute.travelMode === "TRANSIT"
                              ? t.tracker.modeTransit
                              : t.tracker.modeDrive}{" "}
                            {t.tracker.routeLabel}
                          </span>
                          <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
                            {activeRoute.durationText} ·{" "}
                            {formatDistance(activeRoute.distanceMeters, language)}
                          </div>
                        </div>
                        {selectedPlace.directionsUri && (
                          <a
                            href={selectedPlace.directionsUri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 py-2 text-xs font-bold text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] whitespace-normal text-center leading-tight"
                          >
                            <span>{t.tracker.openMapsBtn}</span>
                            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                          </a>
                        )}
                      </div>

                      {/* Mandatory Walking Beta & Accessibility Disclaimers */}
                      <div className="rounded-xl border border-[var(--warning-border)] bg-[var(--warning-surface)] p-3 text-xs text-[var(--warning-text)] flex flex-col gap-1">
                        {activeRoute.warnings.map((w, idx) => (
                          <div key={idx} className="flex items-start gap-2 font-semibold">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                            <span>{w}</span>
                          </div>
                        ))}
                        <p className="text-[11px] opacity-90">{activeRoute.accessibilityNote}</p>
                      </div>

                      {activeRoute.steps.length > 0 && (
                        <ol className="max-h-60 overflow-y-auto divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] px-3.5">
                          {activeRoute.steps.map((step, idx) => (
                            <li key={idx} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                              <div className="flex items-start gap-2">
                                <span className="font-bold text-[var(--accent-text)] tabular-nums">
                                  {idx + 1}.
                                </span>
                                <span className="text-[var(--text-primary)]">{step.instruction}</span>
                              </div>
                              {step.distanceMeters !== undefined && (
                                <span className="shrink-0 font-semibold text-[var(--text-secondary)] tabular-nums">
                                  {formatDistance(step.distanceMeters, language)}
                                </span>
                              )}
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
};
