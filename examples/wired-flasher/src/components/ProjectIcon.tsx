import { useEffect, useState } from "preact/hooks";

interface ProjectIconProps {
  iconBytes?: Uint8Array;
  name: string;
  size?: "sm" | "md";
}

export function ProjectIcon({ iconBytes, name, size = "sm" }: ProjectIconProps) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!iconBytes || iconBytes.length === 0) {
      setUrl(null);
      return;
    }
    const blob = new Blob([new Uint8Array(iconBytes)], { type: "image/png" });
    const objectUrl = URL.createObjectURL(blob);
    setUrl(objectUrl);
    return () => {
      URL.revokeObjectURL(objectUrl);
    };
  }, [iconBytes]);

  const sizeClass = size === "md" ? "w-16 h-16 rounded-2xl" : "w-14 h-14 rounded-xl";

  if (url) {
    return <img src={url} alt={name} class={`${sizeClass} shrink-0 object-cover bg-[#87D2E4]`} />;
  }

  return <div class={`${sizeClass} shrink-0 bg-[#87D2E4]`} aria-hidden="true" />;
}
