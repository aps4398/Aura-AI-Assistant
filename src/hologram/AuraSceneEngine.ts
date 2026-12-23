import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

import {
  AURA_VRM_PATH,
  AssistantExpression,
  AssistantState,
  AuraSettings,
  AvatarMode,
  LipSyncFrame,
  VrmModelInfo,
} from "../types/aura";
import {
  createBeamConeMaterial,
  createDaisDiscMaterial,
  createParticleMaterial,
  createScanRingMaterial,
  getHologramPalette,
} from "./shaders";
import { HologramEffects } from "./HologramEffects";
import { LoadedVrmResult, loadVrmModel } from "../avatar/vrmLoader";
import { AvatarController } from "../avatar/AvatarController";

export interface SceneCallbacks {
  onAvatarModeChange: (mode: AvatarMode, info: VrmModelInfo | null) => void;
  onAvatarLoadError: (message: string) => void;
  onWebGLFailure: (message: string) => void;
  onLipSyncFrame?: (frame: LipSyncFrame) => void;
}

const DAIS_TOP_Y = 0.22;
const EQ_BAR_COUNT = 64;
const MAX_PARTICLES = 360;

// Reusable immutable color constant
const NEUTRAL_RIM_COLOR = new THREE.Color(0xdbeafe);

export class AuraSceneEngine {
  private container: HTMLElement;
  private callbacks: SceneCallbacks;
  private getLipSync: (dt: number) => LipSyncFrame;
  private getMicLevel: () => number;

  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private controls!: OrbitControls;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private isSoftwareGl = false;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;

  // Holographic environment & platform groups
  private hologramEffectsGroup = new THREE.Group();
  private vrmPivot = new THREE.Group();
  private beamMat!: THREE.ShaderMaterial;
  private discMat!: THREE.ShaderMaterial;
  private scanRingMesh!: THREE.Mesh;
  private scanRingMat!: THREE.ShaderMaterial;
  private particlePoints!: THREE.Points;
  private particleMat!: THREE.ShaderMaterial;
  private eqBars!: THREE.InstancedMesh;
  private outerRingGroup = new THREE.Group();
  private innerRingGroup = new THREE.Group();
  private accentRimLight!: THREE.PointLight;
  private keyLight!: THREE.DirectionalLight;
  private rimLight!: THREE.DirectionalLight;
  private daisGlowMat!: THREE.MeshBasicMaterial;
  private floorHaloMesh!: THREE.Mesh;

  // Modular avatar & hologram systems
  private loadedVrm: LoadedVrmResult | null = null;
  private vrmObjectUrl: string | null = null;
  private avatarController = new AvatarController();
  private hologramEffects = new HologramEffects();

  // Dynamic reactive state & instance-scoped scratch math (zero cross-instance collision)
  private dummy = new THREE.Object3D();
  private stateColor = new THREE.Color(0x22d3ee);
  private targetStateColor = new THREE.Color(0x22d3ee);
  private settings: AuraSettings;
  private assistantState: AssistantState = "ready";
  private expressionHint: AssistantExpression = "neutral";
  private micLevel = 0;
  private pointerX = 0;
  private pointerY = 0;
  private smoothedAudio = 0;

  // Central animation timer & loop (THREE.Timer replaces deprecated THREE.Clock)
  private timer = new THREE.Timer();
  private frameId = 0;
  private disposed = false;
  private elapsed = 0;
  private resizeObserver: ResizeObserver | null = null;
  private lastRenderTimestamp = 0;

  // Full-body camera framing (complete avatar + shoes + emitter dais visible)
  private defaultCamPos = new THREE.Vector3(0, 1.24, 3.65);
  private defaultTarget = new THREE.Vector3(0, 1.02, 0);
  private resettingCamera = false;
  private handleControlsStart = (): void => {
    this.resettingCamera = false;
  };

  constructor(
    container: HTMLElement,
    initialSettings: AuraSettings,
    getLipSync: (dt: number) => LipSyncFrame,
    callbacks: SceneCallbacks,
    getMicLevel?: () => number
  ) {
    this.container = container;
    this.settings = { ...initialSettings };
    this.getLipSync = getLipSync;
    this.getMicLevel = getMicLevel ?? (() => this.micLevel);
    this.callbacks = callbacks;

    this.init();
  }

  private detectSoftwareGl(): boolean {
    try {
      const probe = document.createElement("canvas");
      const gl = probe.getContext("webgl2") || probe.getContext("webgl");
      if (!gl) return true;
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
      const gpu = String(gl.getParameter(param) || "");
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    } catch (err) {
      console.warn("[AURA] GPU renderer probe failed; using software fallback:", err);
      return true;
    }
  }

  private init(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.isSoftwareGl = this.detectSoftwareGl();

    try {
      this.renderer = new THREE.WebGLRenderer({
        antialias: !this.isSoftwareGl,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch (err) {
      console.error("[AURA] WebGL initialization failed:", err);
      this.callbacks.onWebGLFailure(
        "WebGL could not be initialized on this device. Please ensure hardware acceleration is enabled."
      );
      return;
    }

    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    const dpr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const canvas = this.renderer.domElement;
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    canvas.addEventListener("webglcontextrestored", this.handleContextRestored, false);
    this.container.appendChild(canvas);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x030712, 0.07);

    // Procedural studio reflections for natural eyes, skin highlights, and brushed metal dais
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const roomEnv = new RoomEnvironment();
    this.envRenderTarget = pmrem.fromScene(roomEnv, 0.04);
    this.scene.environment = this.envRenderTarget.texture;
    roomEnv.dispose();
    pmrem.dispose();

    // Camera framed for full body + dais
    this.camera = new THREE.PerspectiveCamera(34, width / height, 0.1, 60);
    this.camera.position.copy(this.defaultCamPos);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.copy(this.defaultTarget);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.06;
    this.controls.enablePan = false;
    this.controls.minDistance = 1.15;
    this.controls.maxDistance = 6.2;
    this.controls.minPolarAngle = Math.PI * 0.18;
    this.controls.maxPolarAngle = Math.PI * 0.56;
    this.controls.addEventListener("start", this.handleControlsStart);
    this.controls.update();

    this.setupLighting();
    this.buildEmitterDais();
    this.buildHologramVolume();
    this.buildParticles();

    this.vrmPivot.position.set(0, DAIS_TOP_Y, 0);
    this.scene.add(this.hologramEffectsGroup);
    this.scene.add(this.vrmPivot);

    // Subtle UnrealBloom on hardware GPUs (skipped on software WebGL for smooth frame pacing)
    if (!this.isSoftwareGl) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(width, height),
        this.settings.bloomIntensity * 0.45,
        0.46,
        0.72
      );
      this.composer.addPass(this.bloomPass);
    }

    window.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.applySettings(this.settings);
    this.loadDefaultAuraVrm();

    this.timer.connect(document);
    this.timer.reset();
    this.tick();
  }

  private setupLighting(): void {
    // Soft cool hemisphere ambient fill
    const hemi = new THREE.HemisphereLight(0xcffafe, 0x0b1120, 0.68);
    this.scene.add(hemi);

    // Warm-neutral studio key light positioned slightly forward-right for crisp realistic face shading
    this.keyLight = new THREE.DirectionalLight(0xfff1e0, 1.48);
    this.keyLight.position.set(2.1, 3.2, 3.4);
    if (!this.isSoftwareGl) {
      this.keyLight.castShadow = true;
      this.keyLight.shadow.mapSize.set(1024, 1024);
      this.keyLight.shadow.bias = -0.0005;
      this.keyLight.shadow.normalBias = 0.02;
    }
    this.scene.add(this.keyLight);

    // Subtle cool front-left fill to preserve natural cheek/eye depth without washing skin out
    const fillLight = new THREE.DirectionalLight(0xbae6fd, 0.52);
    fillLight.position.set(-2.4, 2.0, 2.4);
    this.scene.add(fillLight);

    // Cyan backlight rim separating hair and shoulders from the dark observatory chamber
    this.rimLight = new THREE.DirectionalLight(0x22d3ee, 1.75);
    this.rimLight.position.set(-1.6, 2.6, -2.6);
    this.scene.add(this.rimLight);

    // Emitter dais core uplight
    this.accentRimLight = new THREE.PointLight(0x22d3ee, 1.75, 5.5, 1.5);
    this.accentRimLight.position.set(0, 0.35, 0.25);
    this.scene.add(this.accentRimLight);
  }

  private buildEmitterDais(): void {
    const daisGroup = new THREE.Group();

    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x0b1325,
      metalness: 0.86,
      roughness: 0.32,
    });
    const brushedCollarMat = new THREE.MeshStandardMaterial({
      color: 0x26354f,
      metalness: 0.92,
      roughness: 0.22,
    });
    this.daisGlowMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.85,
    });

    const baseMesh = new THREE.Mesh(new THREE.CylinderGeometry(1.04, 1.2, 0.12, 64), darkMetalMat);
    baseMesh.position.y = 0.06;
    baseMesh.receiveShadow = true;
    daisGroup.add(baseMesh);

    const collarMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.88, 0.99, 0.08, 64), brushedCollarMat);
    collarMesh.position.y = 0.15;
    daisGroup.add(collarMesh);

    const trimRing = new THREE.Mesh(new THREE.TorusGeometry(0.89, 0.012, 16, 96), this.daisGlowMat);
    trimRing.rotation.x = Math.PI / 2;
    trimRing.position.y = 0.195;
    daisGroup.add(trimRing);

    const lensMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.81, 0.83, 0.03, 64),
      new THREE.MeshStandardMaterial({ color: 0x040b18, metalness: 0.5, roughness: 0.14 })
    );
    lensMesh.position.y = 0.205;
    lensMesh.receiveShadow = true;
    daisGroup.add(lensMesh);

    // Custom holographic projection disc flush on emitter deck
    this.discMat = createDaisDiscMaterial(this.settings.hologramTint);
    const discMesh = new THREE.Mesh(new THREE.CircleGeometry(0.83, 72), this.discMat);
    discMesh.rotation.x = -Math.PI / 2;
    discMesh.position.y = DAIS_TOP_Y + 0.008;
    daisGroup.add(discMesh);

    // Floor ambient halo ring
    this.floorHaloMesh = new THREE.Mesh(
      new THREE.RingGeometry(1.14, 2.25, 64),
      new THREE.MeshBasicMaterial({
        color: 0x0ea5e9,
        transparent: true,
        opacity: 0.07,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
    );
    this.floorHaloMesh.rotation.x = -Math.PI / 2;
    this.floorHaloMesh.position.y = 0.004;
    daisGroup.add(this.floorHaloMesh);

    // Counter-rotating orbital rings
    const outerArc = new THREE.Mesh(
      new THREE.TorusGeometry(1.12, 0.0065, 8, 96, Math.PI * 1.45),
      this.daisGlowMat
    );
    outerArc.rotation.x = Math.PI / 2;
    this.outerRingGroup.add(outerArc);

    const outerArc2 = new THREE.Mesh(
      new THREE.TorusGeometry(1.18, 0.004, 8, 96, Math.PI * 0.72),
      this.daisGlowMat
    );
    outerArc2.rotation.x = Math.PI / 2;
    outerArc2.rotation.z = Math.PI * 0.4;
    this.outerRingGroup.add(outerArc2);
    this.outerRingGroup.position.y = 0.27;
    this.hologramEffectsGroup.add(this.outerRingGroup);

    const innerArc = new THREE.Mesh(
      new THREE.TorusGeometry(0.92, 0.005, 8, 96, Math.PI * 1.15),
      this.daisGlowMat
    );
    innerArc.rotation.x = Math.PI / 2;
    this.innerRingGroup.add(innerArc);
    this.innerRingGroup.position.y = 0.34;
    this.hologramEffectsGroup.add(this.innerRingGroup);

    // 64 audio-reactive frequency equalizer bars
    const barGeo = new THREE.BoxGeometry(0.02, 0.2, 0.02);
    barGeo.translate(0, 0.1, 0);
    const barMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
    });
    this.eqBars = new THREE.InstancedMesh(barGeo, barMat, EQ_BAR_COUNT);
    this.eqBars.frustumCulled = false;
    this.updateEqBars(new Float32Array(32), 0.04);
    this.hologramEffectsGroup.add(this.eqBars);

    this.scene.add(daisGroup);
  }

  private updateEqBars(spectrum: Float32Array, idlePulse: number): void {
    const radius = 0.96;
    const baseY = 0.205;
    for (let i = 0; i < EQ_BAR_COUNT; i++) {
      const angle = (i / EQ_BAR_COUNT) * Math.PI * 2;
      const specIdx = Math.min(
        spectrum.length - 1,
        Math.floor(Math.abs(((i % 32) / 31) * 2 - 1) * (spectrum.length - 1))
      );
      const specVal = spectrum[specIdx] || 0;
      const wave =
        0.08 +
        idlePulse * (0.5 + 0.5 * Math.sin(angle * 4 + this.elapsed * 2.2)) +
        specVal * 1.6;

      this.dummy.position.set(Math.cos(angle) * radius, baseY, Math.sin(angle) * radius);
      this.dummy.rotation.set(0, -angle, 0);
      this.dummy.scale.set(1, Math.max(0.08, wave), 1);
      this.dummy.updateMatrix();
      this.eqBars.setMatrixAt(i, this.dummy.matrix);
    }
    this.eqBars.instanceMatrix.needsUpdate = true;
  }

  private buildHologramVolume(): void {
    const beamGeo = new THREE.CylinderGeometry(1.02, 0.75, 1.98, 48, 1, true);
    this.beamMat = createBeamConeMaterial(this.settings.hologramTint);
    const beamMesh = new THREE.Mesh(beamGeo, this.beamMat);
    beamMesh.position.y = DAIS_TOP_Y + 0.98;
    this.hologramEffectsGroup.add(beamMesh);

    const scanGeo = new THREE.PlaneGeometry(1.82, 1.82);
    this.scanRingMat = createScanRingMaterial(this.settings.hologramTint);
    this.scanRingMesh = new THREE.Mesh(scanGeo, this.scanRingMat);
    this.scanRingMesh.rotation.x = -Math.PI / 2;
    this.scanRingMesh.position.y = 1.0;
    this.hologramEffectsGroup.add(this.scanRingMesh);
  }

  private buildParticles(): void {
    const positions = new Float32Array(MAX_PARTICLES * 3);
    const scales = new Float32Array(MAX_PARTICLES);
    const speeds = new Float32Array(MAX_PARTICLES);
    const phases = new Float32Array(MAX_PARTICLES);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const r = 0.52 + Math.random() * 1.25;
      const theta = Math.random() * Math.PI * 2;
      positions[i * 3] = Math.cos(theta) * r;
      positions[i * 3 + 1] = Math.random() * 3.0;
      positions[i * 3 + 2] = Math.sin(theta) * r;
      scales[i] = 0.45 + Math.random() * 1.25;
      speeds[i] = 0.16 + Math.random() * 0.34;
      phases[i] = Math.random() * Math.PI * 2;
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("aScale", new THREE.BufferAttribute(scales, 1));
    geo.setAttribute("aSpeed", new THREE.BufferAttribute(speeds, 1));
    geo.setAttribute("aPhase", new THREE.BufferAttribute(phases, 1));
    geo.setDrawRange(0, Math.floor(MAX_PARTICLES * this.settings.particleDensity));

    this.particleMat = createParticleMaterial(this.settings.hologramTint);
    this.particleMat.uniforms.uPixelRatio.value = this.renderer.getPixelRatio();
    this.particlePoints = new THREE.Points(geo, this.particleMat);
    this.hologramEffectsGroup.add(this.particlePoints);
  }

  public async loadDefaultAuraVrm(): Promise<void> {
    this.callbacks.onAvatarModeChange("loading", null);
    try {
      await this.loadVrmFromUrl(AURA_VRM_PATH, "aura.vrm", undefined, false);
    } catch (err) {
      const message =
        err instanceof Error
          ? `Failed to load ${AURA_VRM_PATH}: ${err.message}`
          : `Failed to load avatar model at ${AURA_VRM_PATH}.`;
      this.callbacks.onAvatarLoadError(message);
      this.callbacks.onAvatarModeChange("error", null);
    }
  }

  public async loadVrmFromFile(file: File): Promise<VrmModelInfo> {
    if (!file.name.toLowerCase().endsWith(".vrm")) {
      throw new Error("Please select a valid .vrm avatar file.");
    }
    const objUrl = URL.createObjectURL(file);
    try {
      return await this.loadVrmFromUrl(objUrl, file.name, file.size, true);
    } catch (err) {
      URL.revokeObjectURL(objUrl);
      throw err;
    }
  }

  private async loadVrmFromUrl(
    url: string,
    name: string,
    sizeBytes?: number,
    isObjectUrl = false
  ): Promise<VrmModelInfo> {
    const loaded = await loadVrmModel(url, name, DAIS_TOP_Y, sizeBytes);
    if (this.disposed) {
      loaded.dispose();
      if (isObjectUrl) URL.revokeObjectURL(url);
      throw new Error("Scene disposed while loading model.");
    }

    this.clearVrmInternal();
    this.loadedVrm = loaded;
    if (isObjectUrl) this.vrmObjectUrl = url;

    // Bind modular avatar & non-destructive hologram systems
    this.avatarController.attach(loaded.vrm, loaded.orientation);
    this.hologramEffects.bindVrm(loaded);

    // Offset inside vrmPivot so scaling expands symmetrically from feet flush on dais
    loaded.vrm.scene.position.y -= DAIS_TOP_Y;
    this.vrmPivot.add(loaded.vrm.scene);

    // Pre-warm shader programs after attaching onBeforeCompile hologram patches
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.applySettings(this.settings);
    this.callbacks.onAvatarModeChange("vrm", loaded.info);
    return loaded.info;
  }

  private clearVrmInternal(): void {
    if (this.loadedVrm) {
      this.vrmPivot.remove(this.loadedVrm.vrm.scene);
      this.loadedVrm.dispose();
      this.loadedVrm = null;
      this.avatarController.attach(null);
    }
    if (this.vrmObjectUrl) {
      URL.revokeObjectURL(this.vrmObjectUrl);
      this.vrmObjectUrl = null;
    }
  }

  public resetAvatarPosition(): void {
    this.vrmPivot.position.set(0, DAIS_TOP_Y, 0);
    this.vrmPivot.rotation.set(0, 0, 0);
    this.vrmPivot.scale.setScalar(this.settings.avatarScale);
    this.avatarController.reset();
    this.resettingCamera = true;
  }

  public setAssistantState(state: AssistantState): void {
    this.assistantState = state;
  }

  public setExpressionHint(expression: AssistantExpression): void {
    this.expressionHint = expression;
  }

  public setMicLevel(level: number): void {
    this.micLevel = Math.max(0, Math.min(1, level));
  }

  public getAnimationStatus() {
    return this.avatarController.getAnimationStatus();
  }

  public getAnimationDebugSnapshot() {
    return this.avatarController.getDebugSnapshot();
  }

  public playAnimationClip(nameOrPath: string, loop = false) {
    return this.avatarController.playAnimation(nameOrPath, {
      loop,
      forceRestart: true,
      fadeDuration: 0.25,
      timeScale: 1.0,
    });
  }

  public returnAvatarToIdle(): void {
    this.avatarController.returnToIdle();
  }

  public applySettings(next: AuraSettings): void {
    this.settings = { ...next };
    const palette = getHologramPalette(next.hologramTint);
    const holoOn = next.hologramEnabled;

    this.hologramEffectsGroup.visible = holoOn;
    if (this.floorHaloMesh) {
      this.floorHaloMesh.visible = holoOn;
    }
    if (this.rimLight) {
      this.rimLight.intensity = holoOn ? 1.95 : 0.75;
      this.rimLight.color.copy(holoOn ? palette.primary : NEUTRAL_RIM_COLOR);
    }
    if (this.discMat) {
      this.discMat.uniforms.uGlow.value = holoOn ? next.glowIntensity : 0.18;
      this.discMat.uniforms.uPrimary.value.copy(palette.primary);
      this.discMat.uniforms.uSecondary.value.copy(palette.secondary);
    }
    if (this.beamMat) {
      this.beamMat.uniforms.uGlow.value = next.glowIntensity;
      this.beamMat.uniforms.uColor.value.copy(palette.primary);
    }
    if (this.scanRingMat) {
      this.scanRingMat.uniforms.uGlow.value = next.glowIntensity;
      this.scanRingMat.uniforms.uColor.value.copy(palette.primary);
    }
    if (this.particleMat) {
      this.particleMat.uniforms.uGlow.value = next.glowIntensity;
      this.particleMat.uniforms.uColor.value.copy(palette.accent);
      const count = Math.max(24, Math.floor(MAX_PARTICLES * next.particleDensity));
      this.particlePoints.geometry.setDrawRange(0, count);
    }
    if (this.daisGlowMat) {
      this.daisGlowMat.color.copy(palette.primary);
      this.daisGlowMat.opacity = holoOn ? 0.85 : 0.25;
    }
    if (this.bloomPass) {
      this.bloomPass.strength = holoOn ? next.bloomIntensity * 0.45 : 0;
    }

    this.vrmPivot.scale.setScalar(next.avatarScale);

    if (this.renderer && !this.isSoftwareGl) {
      const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
      const qFactor =
        next.renderQuality === "performance" ? 0.85 : next.renderQuality === "high" ? 1.0 : 0.92;
      this.renderer.setPixelRatio(Math.max(1, baseDpr * qFactor));
    }
  }

  private handlePointerMove = (e: PointerEvent): void => {
    const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
    const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
    this.pointerX = Math.max(-1, Math.min(1, nx));
    this.pointerY = Math.max(-1, Math.min(1, ny));
  };

  private handleResize(): void {
    if (this.disposed || !this.renderer) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    if (this.composer) this.composer.setSize(width, height);
    if (this.bloomPass) this.bloomPass.resolution.set(width, height);
    if (this.particleMat) this.particleMat.uniforms.uPixelRatio.value = this.renderer.getPixelRatio();
  }

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
  };

  private handleContextRestored = (): void => {
    this.timer.reset();
    this.tick();
  };

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync !== "function") {
      this.frameId = window.setTimeout(cb, 80);
      return;
    }
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const status = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (status === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 6);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 6);
  }

  private scheduleNextFrame(): void {
    if (this.disposed) return;
    if (this.isSoftwareGl) {
      this.afterDraw(() => this.tick());
    } else {
      this.frameId = requestAnimationFrame(() => this.tick());
    }
  }

  private tick(): void {
    if (this.disposed) return;

    const now = performance.now();
    if (!this.isSoftwareGl && this.settings.targetFps === 30) {
      if (now - this.lastRenderTimestamp < 31) {
        this.scheduleNextFrame();
        return;
      }
    }
    this.lastRenderTimestamp = now;

    this.timer.update(now);
    const dt = Math.min(0.1, Math.max(0.001, this.timer.getDelta()));
    this.elapsed += dt;

    // Sample live audio output lip-sync frame
    const lipSync = this.getLipSync(dt);
    this.callbacks.onLipSyncFrame?.(lipSync);

    const liveMic = this.getMicLevel();
    const envAudio = lipSync.isSpeaking
      ? lipSync.volume
      : this.assistantState === "listening"
      ? liveMic * 0.45
      : 0;
    this.smoothedAudio += (envAudio - this.smoothedAudio) * (1 - Math.exp(-14 * dt));

    // Smooth state tint transitions
    if (this.assistantState === "thinking") this.targetStateColor.setHex(0x6366f1);
    else if (this.assistantState === "listening") this.targetStateColor.setHex(0x38bdf8);
    else if (this.assistantState === "greeting") this.targetStateColor.setHex(0x2dd4bf);
    else if (this.assistantState === "emotional") this.targetStateColor.setHex(0xa78bfa);
    else if (this.assistantState === "error") this.targetStateColor.setHex(0xf59e0b);
    else this.targetStateColor.setHex(getHologramPalette(this.settings.hologramTint).primary.getHex());

    this.stateColor.lerp(this.targetStateColor, 1 - Math.exp(-4 * dt));

    // Update platform & holographic shaders
    const holoOn = this.settings.hologramEnabled;
    const animSpeed = this.settings.animationEnabled
      ? 0.65 + this.settings.animationIntensity * 0.35
      : 0.12;

    this.discMat.uniforms.uTime.value = this.elapsed;
    this.discMat.uniforms.uAudio.value = this.smoothedAudio;

    if (holoOn) {
      this.beamMat.uniforms.uTime.value = this.elapsed;
      this.beamMat.uniforms.uAudio.value = this.smoothedAudio;

      this.scanRingMat.uniforms.uTime.value = this.elapsed;
      this.scanRingMat.uniforms.uAudio.value = this.smoothedAudio;
      this.scanRingMesh.position.y = DAIS_TOP_Y + 0.08 + ((this.elapsed * 0.38) % 1.72);

      this.particleMat.uniforms.uTime.value = this.elapsed;
      this.particleMat.uniforms.uAudio.value = this.smoothedAudio;

      this.outerRingGroup.rotation.y = this.elapsed * 0.22 * animSpeed;
      this.innerRingGroup.rotation.y = -this.elapsed * 0.36 * animSpeed;
      this.innerRingGroup.position.y =
        0.33 + Math.sin(this.elapsed * 1.4) * 0.018 + this.smoothedAudio * 0.04;

      const idleWave = 0.05 + (this.assistantState === "thinking" ? 0.15 : 0.03);
      this.updateEqBars(lipSync.spectrum, idleWave);
    }

    this.accentRimLight.color.copy(this.stateColor);
    this.accentRimLight.intensity = holoOn ? 1.9 + this.smoothedAudio * 2.0 : 0.45;

    // Update loaded VRM avatar animation, expressions, and lip sync
    if (this.loadedVrm) {
      this.avatarController.update(dt, {
        state: this.assistantState,
        emotionHint: this.expressionHint,
        lipSync,
        animationEnabled: this.settings.animationEnabled,
        animationIntensity: this.settings.animationIntensity,
        autoBlinkEnabled: this.settings.autoBlinkEnabled,
        headMovementEnabled: this.settings.headMovementEnabled,
        gesturesEnabled: this.settings.gesturesEnabled,
        pointerX: this.pointerX,
        pointerY: this.pointerY,
      });

      this.hologramEffects.update(
        this.loadedVrm,
        this.elapsed,
        lipSync.isSpeaking ? lipSync.volume : this.smoothedAudio * 0.4,
        this.stateColor,
        holoOn,
        this.settings.hologramOpacity,
        this.settings.glowIntensity
      );
    }

    // Smooth camera reset damping
    if (this.resettingCamera) {
      this.camera.position.lerp(this.defaultCamPos, 1 - Math.exp(-6 * dt));
      this.controls.target.lerp(this.defaultTarget, 1 - Math.exp(-6 * dt));
      if (this.camera.position.distanceTo(this.defaultCamPos) < 0.015) {
        this.camera.position.copy(this.defaultCamPos);
        this.controls.target.copy(this.defaultTarget);
        this.resettingCamera = false;
      }
    }

    this.controls.update();

    if (this.composer && !this.isSoftwareGl) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    this.scheduleNextFrame();
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.removeEventListener("pointermove", this.handlePointerMove);
    this.resizeObserver?.disconnect();
    this.timer.dispose();

    this.avatarController.dispose();
    this.clearVrmInternal();
    this.controls?.removeEventListener("start", this.handleControlsStart);
    this.controls?.dispose();

    if (this.renderer) {
      const canvas = this.renderer.domElement;
      canvas.removeEventListener("webglcontextlost", this.handleContextLost);
      canvas.removeEventListener("webglcontextrestored", this.handleContextRestored);
    }

    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    this.scene?.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
        disposedGeos.add(mesh.geometry);
        mesh.geometry.dispose();
      }
      const mat = mesh.material;
      if (Array.isArray(mat)) {
        mat.forEach((m) => {
          if (!disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose();
          }
        });
      } else if (mat && !disposedMats.has(mat)) {
        disposedMats.add(mat);
        mat.dispose();
      }
    });

    if (this.envRenderTarget) {
      this.envRenderTarget.dispose();
      this.envRenderTarget = null;
    }
    if (this.scene) {
      this.scene.environment = null;
    }

    this.composer?.dispose();
    this.renderer?.dispose();
    if (this.renderer?.domElement?.parentNode) {
      this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
    }
  }
}
