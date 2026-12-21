import * as THREE from "three";

export interface HologramPalette {
  primary: THREE.Color;
  secondary: THREE.Color;
  accent: THREE.Color;
}

export function getHologramPalette(tint: "cyan" | "sapphire" | "ice"): HologramPalette {
  if (tint === "sapphire") {
    return {
      primary: new THREE.Color(0x3b82f6),
      secondary: new THREE.Color(0x38bdf8),
      accent: new THREE.Color(0x93c5fd),
    };
  }
  if (tint === "ice") {
    return {
      primary: new THREE.Color(0x67e8f9),
      secondary: new THREE.Color(0xa5f3fc),
      accent: new THREE.Color(0xe0f2fe),
    };
  }
  return {
    primary: new THREE.Color(0x22d3ee),
    secondary: new THREE.Color(0x0ea5e9),
    accent: new THREE.Color(0x67e8f9),
  };
}

/**
 * Custom shader for the default holographic female projection portrait.
 * Cleanly keys out the pure-black studio backdrop using smooth luminance alpha,
 * adds animated holographic scanlines, a gentle sweeping scan bar, bottom
 * emission fade into the projector cone, and real-time audio reactivity.
 */
export function createPortraitHologramMaterial(
  texture: THREE.Texture,
  tint: "cyan" | "sapphire" | "ice"
): THREE.ShaderMaterial {
  const palette = getHologramPalette(tint);
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: texture },
      uTime: { value: 0 },
      uAudio: { value: 0 },
      uSpeaking: { value: 0 },
      uOpacity: { value: 0.92 },
      uGlow: { value: 0.85 },
      uPrimaryColor: { value: palette.primary.clone() },
      uSecondaryColor: { value: palette.secondary.clone() },
      uStateTint: { value: new THREE.Color(0x22d3ee) },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uAudio;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;

      void main() {
        vUv = uv;
        vec3 pos = position;
        // Subtle holographic micro-breath curve
        float breath = sin(uTime * 1.4) * 0.008;
        pos.z += sin(uv.y * 6.28318 + uTime * 1.8) * 0.006 * (1.0 + uAudio * 0.9);
        pos.y += breath * smoothstep(0.0, 0.8, uv.y);

        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        vViewPos = -mvPos.xyz;
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uTime;
      uniform float uAudio;
      uniform float uSpeaking;
      uniform float uOpacity;
      uniform float uGlow;
      uniform vec3 uPrimaryColor;
      uniform vec3 uSecondaryColor;
      uniform vec3 uStateTint;

      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;

      float hash(float n) {
        return fract(sin(n) * 43758.5453123);
      }

      void main() {
        // Ultra-subtle digital horizontal jitter during loud speech peaks
        float jitterBand = step(0.985, sin(vUv.y * 38.0 - uTime * 5.0));
        float jitterX = jitterBand * (hash(floor(uTime * 24.0)) - 0.5) * 0.003 * (0.25 + uAudio);
        vec2 uv = clamp(vUv + vec2(jitterX, 0.0), 0.0, 1.0);

        vec3 tex = texture2D(uMap, uv).rgb;
        float luma = dot(tex, vec3(0.299, 0.587, 0.114));

        // Smooth luminance alpha keying to remove pure black background completely
        float keyAlpha = smoothstep(0.025, 0.22, luma);

        // Edge fades so portrait floats seamlessly inside the hologram beam
        float bottomFade = smoothstep(0.0, 0.24, vUv.y);
        float sideFade = smoothstep(0.0, 0.10, vUv.x) * smoothstep(1.0, 0.90, vUv.x);
        float topFade = smoothstep(1.0, 0.92, vUv.y);

        // Fine holographic scanlines + subtle drifting scan sweep
        float scanline = 0.90 + 0.10 * sin(vUv.y * 420.0 - uTime * 6.5);
        float sweepPos = fract(uTime * 0.16);
        float sweep = smoothstep(0.09, 0.0, abs(vUv.y - sweepPos)) * (0.22 + uAudio * 0.35);

        // Slight rim enhancement on silhouette gradient
        vec3 baseColor = mix(tex, tex * (0.85 + uPrimaryColor * 0.48), 0.38);
        vec3 holoGlow = mix(uPrimaryColor, uStateTint, 0.35) * (sweep + uAudio * 0.18 * (1.0 - bottomFade * 0.35));

        // Subtle voice-reactive energy ripple rising from collar/chest when speaking
        float waveY = sin(vUv.y * 28.0 - uTime * 9.0) * 0.5 + 0.5;
        float speechRipple = waveY * uSpeaking * uAudio * 0.18 * (1.0 - smoothstep(0.55, 0.95, vUv.y));

        vec3 finalColor = baseColor * scanline * (0.94 + uGlow * 0.28 + uAudio * 0.22);
        finalColor += holoGlow * (0.55 + uGlow * 0.65);
        finalColor += uSecondaryColor * speechRipple;

        float alpha = keyAlpha * bottomFade * sideFade * topFade * uOpacity;
        if (alpha < 0.01) discard;

        gl_FragColor = vec4(finalColor, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * Volumetric projector beam cone rising softly from the holographic dais.
 */
export function createBeamConeMaterial(tint: "cyan" | "sapphire" | "ice"): THREE.ShaderMaterial {
  const palette = getHologramPalette(tint);
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAudio: { value: 0 },
      uGlow: { value: 0.85 },
      uColor: { value: palette.primary.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;

      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uAudio;
      uniform float uGlow;
      uniform vec3 uColor;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewPos;

      void main() {
        vec3 viewDir = normalize(vViewPos);
        float fresnel = pow(1.0 - abs(dot(viewDir, vNormal)), 2.2);

        float verticalFade = smoothstep(0.0, 0.14, vUv.y) * smoothstep(1.0, 0.12, vUv.y);
        float streaks = 0.72 + 0.28 * sin(vUv.x * 36.0 + uTime * 0.6) * sin(vUv.y * 12.0 - uTime * 2.2);
        float intensity = verticalFade * (0.12 + fresnel * 0.55) * streaks * (0.45 + uGlow * 0.55 + uAudio * 0.6);

        gl_FragColor = vec4(uColor * (1.0 + uAudio * 0.3), clamp(intensity * 0.42, 0.0, 0.48));
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}

/**
 * Circular holographic projection disc with concentric precision arcs and pulse wave.
 */
export function createDaisDiscMaterial(tint: "cyan" | "sapphire" | "ice"): THREE.ShaderMaterial {
  const palette = getHologramPalette(tint);
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAudio: { value: 0 },
      uGlow: { value: 0.85 },
      uPrimary: { value: palette.primary.clone() },
      uSecondary: { value: palette.secondary.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uAudio;
      uniform float uGlow;
      uniform vec3 uPrimary;
      uniform vec3 uSecondary;
      varying vec2 vUv;

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;
        float angle = atan(p.y, p.x);

        // Soft glowing core
        float core = exp(-r * r * 6.0) * (0.45 + uAudio * 0.55);

        // Concentric crisp rings
        float ring1 = smoothstep(0.018, 0.004, abs(r - 0.38));
        float ring2 = smoothstep(0.014, 0.003, abs(r - 0.64));
        float ring3 = smoothstep(0.02, 0.004, abs(r - 0.90));

        // Rotating segmented reticle ticks
        float seg1 = step(0.25, sin(angle * 8.0 + uTime * 0.55)) * smoothstep(0.03, 0.006, abs(r - 0.76));
        float seg2 = step(0.65, sin(angle * 36.0 - uTime * 0.25)) * smoothstep(0.025, 0.006, abs(r - 0.52));

        // Expanding audio pulse ripple
        float pulseR = fract(uTime * 0.42);
        float pulse = smoothstep(0.06, 0.0, abs(r - pulseR)) * (1.0 - pulseR) * (0.25 + uAudio * 1.1);

        // Subtle radial grid spokes
        float spokes = smoothstep(0.996, 1.0, abs(cos(angle * 6.0))) * smoothstep(0.25, 0.92, r) * 0.22;

        float brightness = (core + ring1 * 0.9 + ring2 * 0.75 + ring3 * 1.1 + seg1 * 0.6 + seg2 * 0.45 + pulse + spokes);
        vec3 col = mix(uSecondary, uPrimary, smoothstep(0.0, 0.9, r)) * brightness * (0.55 + uGlow * 0.65);

        float edgeFade = smoothstep(1.0, 0.88, r);
        float alpha = clamp(brightness * 0.68 * edgeFade, 0.0, 0.92);

        gl_FragColor = vec4(col, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/**
 * Rising floating holographic energy particle shader.
 */
export function createParticleMaterial(tint: "cyan" | "sapphire" | "ice"): THREE.ShaderMaterial {
  const palette = getHologramPalette(tint);
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAudio: { value: 0 },
      uPixelRatio: { value: 1 },
      uGlow: { value: 0.85 },
      uColor: { value: palette.accent.clone() },
    },
    vertexShader: `
      attribute float aScale;
      attribute float aSpeed;
      attribute float aPhase;

      uniform float uTime;
      uniform float uAudio;
      uniform float uPixelRatio;

      varying float vAlpha;

      void main() {
        vec3 pos = position;
        float cycle = mod(pos.y + uTime * aSpeed * (0.65 + uAudio * 0.85), 3.4);
        pos.y = cycle - 0.15;

        // Gentle orbital swirl around the hologram column
        float angle = uTime * 0.22 * aSpeed + aPhase;
        float radius = length(pos.xz);
        pos.x = cos(angle) * radius;
        pos.z = sin(angle) * radius;

        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        gl_Position = projectionMatrix * mvPos;
        gl_PointSize = aScale * (18.0 + uAudio * 10.0) * uPixelRatio * (1.0 / max(1.0, -mvPos.z));

        float fadeIn = smoothstep(-0.15, 0.35, pos.y);
        float fadeOut = smoothstep(3.25, 2.25, pos.y);
        vAlpha = fadeIn * fadeOut * (0.4 + 0.35 * sin(uTime * 2.5 + aPhase));
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uGlow;
      varying float vAlpha;

      void main() {
        float dist = length(gl_PointCoord - 0.5);
        if (dist > 0.5) discard;
        float glow = smoothstep(0.5, 0.05, dist);
        glow = pow(glow, 1.7);
        gl_FragColor = vec4(uColor * (0.85 + uGlow * 0.55), glow * vAlpha * 0.72);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
}

/**
 * Horizontal holographic scanning plane sweeping softly across the projection volume.
 */
export function createScanRingMaterial(tint: "cyan" | "sapphire" | "ice"): THREE.ShaderMaterial {
  const palette = getHologramPalette(tint);
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uAudio: { value: 0 },
      uGlow: { value: 0.85 },
      uColor: { value: palette.primary.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uAudio;
      uniform float uGlow;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float ring = smoothstep(0.06, 0.0, abs(r - 0.96));
        float alpha = ring * (0.28 + uAudio * 0.5) * (0.5 + uGlow * 0.5);
        if (alpha < 0.01) discard;
        gl_FragColor = vec4(uColor * 1.4, alpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
}
