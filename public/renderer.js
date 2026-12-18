// Harness's Electron build emits premultiplied RGB in screencast images.
// A normal screenshot instead uses straight RGB. Decode each exactly once.
export function renderer(canvas) {
  const gl = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) return softwareRenderer(canvas);
  let source;
  function setup() {
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    source = gl.createFramebuffer();
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source);
    gl.framebufferTexture2D(
      gl.READ_FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      texture,
      0,
    );
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }
  setup();
  canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
  canvas.addEventListener("webglcontextrestored", setup);
  return {
    clear: () => gl.clear(gl.COLOR_BUFFER_BIT),
    draw(frame) {
      const { width: w, height: h } = frame;
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA8,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        frame,
      );
      // Replace even fully transparent pixels. Flip the top-down bitmap on upload.
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source);
      gl.blitFramebuffer(
        0,
        0,
        w,
        h,
        0,
        h,
        w,
        0,
        gl.COLOR_BUFFER_BIT,
        gl.NEAREST,
      );
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    },
  };
}

function softwareRenderer(canvas) {
  const ctx = canvas.getContext("2d", {
    alpha: true,
    willReadFrequently: true,
  });
  return {
    clear: () => ctx.clearRect(0, 0, canvas.width, canvas.height),
    draw(frame, premultiplied) {
      ctx.globalCompositeOperation = "copy";
      ctx.drawImage(frame, 0, 0);
      if (!premultiplied) return;
      const pixels = ctx.getImageData(0, 0, frame.width, frame.height);
      const { data } = pixels;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] === 255 || data[i] === 0) continue;
        const scale = 255 / data[i];
        data[i - 3] *= scale;
        data[i - 2] *= scale;
        data[i - 1] *= scale;
      }
      ctx.putImageData(pixels, 0, 0);
    },
  };
}

// Rebuild before async image decoding. Reference order follows the socket,
// even if a later bitmap finishes decoding first.
export function restoreFrame(data, previous, ranges) {
  const bytes = new Uint8Array(data);
  if (!ranges) return bytes;
  if (
    !previous ||
    !Array.isArray(ranges) ||
    ranges.length > 128 ||
    ranges.length % 2
  )
    throw Error("Invalid frame reference");
  let length = bytes.length,
    end = 0;
  for (let i = 0; i < ranges.length; i += 2) {
    const at = ranges[i],
      count = ranges[i + 1];
    if (
      !Number.isSafeInteger(at) ||
      !Number.isSafeInteger(count) ||
      count <= 0 ||
      at < end ||
      at + count > previous.length ||
      at > length
    )
      throw Error("Invalid frame span");
    end = at + count;
    length += count;
  }
  if (length > 16 * 1024 * 1024) throw Error("Frame too large");
  const result = new Uint8Array(length);
  let src = 0,
    dest = 0;
  for (let i = 0; i < ranges.length; i += 2) {
    const at = ranges[i],
      count = ranges[i + 1];
    result.set(bytes.subarray(src, src + at - dest), dest);
    src += at - dest;
    result.set(previous.subarray(at, at + count), at);
    dest = at + count;
  }
  result.set(bytes.subarray(src), dest);
  return result;
}
