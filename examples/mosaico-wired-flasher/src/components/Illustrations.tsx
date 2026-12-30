import { useI18n } from "../i18n";

export function VibeModeGuideIllustration() {
  const { t } = useI18n();

  return (
    <svg
      viewBox="0 0 560 196"
      fill="none"
      class="w-full h-full max-w-[560px]"
      role="img"
      aria-label={t("illustration.ariaLabel")}
    >
      {/* Left: Mosaico device showing Vibe Mode splash */}
      <g transform="translate(72, 16)">
        {/* Top-right orange button */}
        <rect x="97" y="-4" width="20" height="5" rx="2.5" fill="#FF4D00" />
        {/* Bottom-left subtle button */}
        <rect x="26" y="138" width="18" height="3.5" rx="1.5" fill="#D4D7DD" />
        {/* Bottom-right power button (highlighted orange) */}
        <rect x="97" y="138" width="20" height="3.5" rx="1.5" fill="#FF4D00" />
        <rect x="97" y="144" width="20" height="2.2" rx="1.1" fill="#FF4D00" />

        {/* Metallic outer body */}
        <rect x="0" y="0" width="142" height="138" rx="14" fill="#B5B9C0" />
        {/* Black display */}
        <rect x="3" y="3" width="136" height="132" rx="12" fill="#060606" />

        {/* Pixel terminal prompt ">_" */}
        <g transform="translate(46, 44)">
          <rect x="0" y="0" width="5" height="5" fill="#FFFFFF" />
          <rect x="5" y="5" width="5" height="5" fill="#FFFFFF" />
          <rect x="10" y="10" width="5" height="5" fill="#FFFFFF" />
          <rect x="5" y="15" width="5" height="5" fill="#FFFFFF" />
          <rect x="0" y="20" width="5" height="5" fill="#FFFFFF" />
          <rect x="17" y="20" width="18" height="5" fill="#FF4D00" />
        </g>

        {/* Dot-matrix "Vibe Mode" text */}
        <text
          x="71"
          y="96"
          text-anchor="middle"
          fill="#E5E7EB"
          font-size="13"
          font-family="ui-monospace, SFMono-Regular, Menlo, monospace"
          letter-spacing="1.6"
        >
          Vibe Mode
        </text>

        {/* Power button callout arrow & label */}
        <g transform="translate(107, 152)">
          <line x1="0" y1="12" x2="0" y2="2" stroke="#FF4D00" stroke-width="1.5" stroke-linecap="round" />
          <polyline
            points="-3.5,5.5 0,2 3.5,5.5"
            stroke="#FF4D00"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <text x="10" y="14" fill="#666666" font-size="9.5" font-family="PingFang SC, Microsoft YaHei, sans-serif">
            {t("illustration.holdPower")}
          </text>
        </g>
      </g>

      {/* Middle: Dotted orange chevron */}
      <g transform="translate(268, 76)">
        <circle cx="4" cy="4" r="2.6" fill="#FF4D00" />
        <circle cx="11" cy="10" r="2.6" fill="#FF4D00" />
        <circle cx="18" cy="16" r="2.6" fill="#FF4D00" />
        <circle cx="11" cy="22" r="2.6" fill="#FF4D00" />
        <circle cx="4" cy="28" r="2.6" fill="#FF4D00" />
      </g>

      {/* Right: Smaller Mosaico device connected via USB to laptop */}
      <g transform="translate(328, 36)">
        {/* Top-right orange button */}
        <rect x="57" y="-3" width="12" height="3.5" rx="1.5" fill="#FF4D00" />
        {/* Device frame */}
        <rect x="0" y="0" width="84" height="82" rx="9" fill="#B5B9C0" />
        <rect x="2.5" y="2.5" width="79" height="77" rx="7.5" fill="#121212" />

        {/* Top status dots */}
        <text x="8" y="10" fill="#8C8C8C" font-size="4.5" font-family="sans-serif">
          Vibe Mode
        </text>
        <circle cx="72" cy="8.5" r="1.5" fill="#4ADE80" />

        {/* Left hero card: make ideas run */}
        <rect x="6" y="13" width="44" height="30" rx="3.5" fill="#FFFFFF" />
        <text x="9" y="21" fill="#1A1A1A" font-size="5.5" font-weight="600" font-family="sans-serif">
          make ideas
        </text>
        <text x="9" y="34" fill="#FF4D00" font-size="14" font-weight="800" font-family="sans-serif">
          run
        </text>
        <text x="9" y="40" fill="#777777" font-size="3.8" font-family="sans-serif">
          Snap ideas together.
        </text>

        {/* Right hero tile */}
        <rect x="53" y="13" width="25" height="30" rx="3.5" fill="#1F2227" />
        <rect x="61" y="19" width="4" height="4" fill="#E5E7EB" />
        <rect x="59" y="24" width="8" height="6" fill="#E5E7EB" />
        <rect x="67" y="25" width="5" height="5" fill="#FF4D00" />
        <rect x="59" y="31" width="3" height="5" fill="#E5E7EB" />
        <rect x="64" y="31" width="3" height="5" fill="#E5E7EB" />

        {/* Middle My Ideas bar */}
        <rect x="6" y="46" width="72" height="14" rx="3" fill="#23262C" />
        <text x="10" y="54" fill="#FFFFFF" font-size="5.5" font-weight="600" font-family="sans-serif">
          My Ideas
        </text>
        <text x="68" y="55" fill="#FFFFFF" font-size="6.5" font-weight="700" font-family="sans-serif">
          2
        </text>

        {/* Bottom 3 tiles */}
        <rect x="6" y="63" width="22" height="13" rx="2.5" fill="#23262C" />
        <rect x="31" y="63" width="22" height="13" rx="2.5" fill="#23262C" />
        <rect x="56" y="63" width="22" height="13" rx="2.5" fill="#23262C" />
        <text x="17" y="72.5" text-anchor="middle" fill="#D1D5DB" font-size="4.2" font-family="sans-serif">
          Develop
        </text>
        <text x="42" y="72.5" text-anchor="middle" fill="#D1D5DB" font-size="4.2" font-family="sans-serif">
          Download
        </text>
        <text x="67" y="72.5" text-anchor="middle" fill="#D1D5DB" font-size="4.2" font-family="sans-serif">
          Settings
        </text>

        {/* USB plug & curved cable to laptop */}
        <rect x="36" y="82" width="12" height="14" rx="2" fill="#E2E5EA" stroke="#CBD0D8" stroke-width="0.8" />
        <text x="42" y="91" text-anchor="middle" fill="#7A818D" font-size="4.5" font-weight="600">
          USB
        </text>
        <path
          d="M42 96 V112 C42 128 54 134 72 134 H92 C108 134 114 126 114 114 V104 C114 98 119 95 126 95 H134"
          stroke="#7A808A"
          stroke-width="2.6"
          stroke-linecap="round"
          fill="none"
        />
        {/* USB plug entering laptop */}
        <rect x="131" y="91" width="11" height="8" rx="1.5" fill="#E2E5EA" stroke="#CBD0D8" stroke-width="0.8" />
      </g>

      {/* Laptop on far right (cropped edge like design) */}
      <g transform="translate(470, 34)">
        {/* Screen lid */}
        <rect x="12" y="0" width="90" height="82" rx="6" fill="#4B5059" />
        <rect x="16" y="5" width="84" height="72" rx="2.5" fill="#FFFFFF" />
        {/* Keyboard base */}
        <path d="M12 82 L0 110 C-1 113 1 116 5 116 H102 V82 Z" fill="#D3D6DC" />
        <path d="M1 112 H102 V115 C102 116 101 117 99 117 H4 C2 117 1 115 1 112 Z" fill="#B6BBC4" />
        {/* Stylized keyboard rows */}
        <g fill="#7C828D">
          <rect x="16" y="88" width="74" height="3.2" rx="1" />
          <rect x="13" y="94" width="77" height="3.2" rx="1" />
          <rect x="10" y="100" width="80" height="3.2" rx="1" />
          <rect x="26" y="106" width="42" height="3.2" rx="1" />
        </g>
      </g>
    </svg>
  );
}
