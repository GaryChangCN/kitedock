// CSS pixels before application zoom. Never pass arbitrary CDP fields through.
export function viewportSize(value) {
  const { width, height } = value ?? {};
  if (
    Number.isInteger(width) &&
    width >= 320 &&
    width <= 3840 &&
    Number.isInteger(height) &&
    height >= 240 &&
    height <= 3840 &&
    width * height <= 3840 * 2160
  )
    return { width, height };
}

export function boundedSize(w, h) {
  const factor = Math.min(
    1,
    3840 / Math.max(w, h),
    Math.sqrt((3840 * 2160) / (w * h)),
  );
  return {
    width: Math.max(320, Math.floor(w * factor)),
    height: Math.max(240, Math.floor(h * factor)),
  };
}

export function sameSize(a, b) {
  return a?.width === b?.width && a?.height === b?.height;
}

// Override the content area only. For a virtual viewport, keep CDP scale at
// one so screencast frames and input cover exactly the same CSS rectangle.
export function metrics(base, size, percent) {
  const scale = percent / 100;
  const { width, height } = size || base;
  return {
    mobile: false,
    deviceScaleFactor: size ? 1 : 0,
    scale: size ? 1 : scale,
    width: Math.round(width / scale),
    height: Math.round(height / scale),
  };
}
