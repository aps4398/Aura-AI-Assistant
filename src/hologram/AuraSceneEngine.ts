import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";

import portraitUrl from "../assets/images/aura_hologram_portrait_1797869575060.jpg";
import {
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
  createPortraitHologramMaterial,
  createScanRingMaterial,
  getHologramPalette,
} from "./shaders";
import {
  applyHologramLookToVrm,
  LoadedVrmResult,
  loadVrmModel,
} from "../avatar/vrmLoader";
import { VrmExpressionController } from "../avatar/expressionController";

export interface SceneCallbacks {
  onAvatarModeChange: (mode: AvatarMode, info: VrmModelInfo | null) => void;
  onWebGLFailure: (message: string) => void;
  onLipSyncFrame?: (frame: LipSyncFrame) => void;
}

const DAIS_TOP_Y = 0.22;
const EQ_BAR_COUNT = 64;
const MAX_PARTICLES = 420;

// Reusable module-scope math objects (zero GC in render loop)
const _dummy = new THREE.Object3D();
const _stateColor = new THREE.Color();
const _targetStateColor = new THREE.Color();
const _tintColor = new THREE.Color();

export class AuraSceneEngine {
  private container: HTMLElement;
  private callbacks: SceneCallbacks;
  private getLipSync: (dt: number) => LipSyncFrame;

  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private controls!: OrbitControls;
  private composer: EffectComposer | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private isSoftwareGl = false;

  // Scene groups & holographic assets
  private hologramRoot = new THREE.Group();
  private portraitMesh!: THREE.Mesh;
  private portraitMat!: THREE.ShaderMaterial;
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
  private daisGlowMat!: THREE.MeshBasicMaterial;

  // VRM avatar state
  private loadedVrm: LoadedVrmResult | null = null;
  private vrmPivot = new THREE.Group();
  private vrmObjectUrl: string | null = null;
  private expressionController = new VrmExpressionController();

  // Dynamic reactive state (updated via setters without re-mounting)
  private settings: AuraSettings;
  private assistantState: AssistantState = "ready";
  private expressionHint: AssistantExpression = "neutral";
  private micLevel = 0;
  private pointerX = 0;
  private pointerY = 0;
  private smoothedAudio = 0;

  // Loop management
  private frameId = 0;
  private disposed = false;
  private lastTime = 0;
  private elapsed = 0;
  private resizeObserver: ResizeObserver | null = null;
  private lastRenderTimestamp = 0;

  // Camera reset target
  private defaultCamPos = new THREE.Vector3(0, 1.38, 3.85);
  private defaultTarget = new THREE.Vector3(0, 1.08, 0);
  private resettingCamera = false;

  constructor(
    container: HTMLElement,
    initialSettings: AuraSettings,
    getLipSync: (dt: number) => LipSyncFrame,
    callbacks: SceneCallbacks
  ) {
    this.container = container;
    this.settings = { ...initialSettings };
    this.getLipSync = getLipSync;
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
    } catch {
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
    } catch {
      this.callbacks.onWebGLFailure(
        "WebGL could not be initialized on this device. Ensure hardware acceleration is enabled."
      );
      return;
    }

    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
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

    // Scene + atmospheric depth fog
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(0x030712, 0.085);

    // Procedural studio environment map for anodized metals on the emitter dais
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // Camera positioned cleanly for bust + full holographic dais framing
    this.camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 60);
    this.camera.position.copy(this.defaultCamPos);

    // Smooth orbit controls
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.copy(this.defaultTarget);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.06;
    this.controls.enablePan = false;
    this.controls.minDistance = 2.0;
    this.controls.maxDistance = 6.2;
    this.controls.minPolarAngle = Math.PI * 0.22;
    this.controls.maxPolarAngle = Math.PI * 0.56;
    this.controls.addEventListener("start", () => {
      this.resettingCamera = false;
    });
    this.controls.update();

    this.setupLighting();
    this.buildEmitterDais();
    this.buildHologramVolume();
    this.buildPortraitFallback();
    this.buildParticles();
    this.vrmPivot.position.set(0, DAIS_TOP_Y, 0);
    this.hologramRoot.add(this.vrmPivot);
    this.scene.add(this.hologramRoot);

    // Selective/subtle UnrealBloom on hardware GPUs
    if (!this.isSoftwareGl) {
      this.composer = new EffectComposer(this.renderer);
      this.composer.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(
        new THREE.Vector2(width, height),
        this.settings.bloomIntensity * 0.5,
        0.48,
        0.65
      );
      this.composer.addPass(this.bloomPass);
    }

    // Attempt auto-load if user placed a VRM model at /models/aura.vrm
    this.tryAutoLoadDefaultVrm();

    // Events
    window.addEventListener("pointermove", this.handlePointerMove, { passive: true });
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    // Pre-warm shaders on hardware GPU
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.applySettings(this.settings);
    this.lastTime = performance.now();
    this.tick();
  }

  private setupLighting(): void {
    // Cool hemisphere sky/floor fill
    const hemi = new THREE.HemisphereLight(0x8be9fd, 0x0b1120, 0.7);
    this.scene.add(hemi);

    // Key directional light (warm-neutral front-right for realistic facial depth on VRM models)
    const keyLight = new THREE.DirectionalLight(0xeef6ff, 1.8);
    keyLight.position.set(2.4, 3.8, 3.2);
    if (!this.isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    this.scene.add(keyLight);

    // Cyan rim backlight separating silhouette sharply from dark chamber
    const rimLight = new THREE.DirectionalLight(0x22d3ee, 1.9);
    rimLight.position.set(-2.2, 2.6, -2.8);
    this.scene.add(rimLight);

    // Subtle emitter uplight from holographic dais core
    this.accentRimLight = new THREE.PointLight(0x22d3ee, 2.2, 6, 1.6);
    this.accentRimLight.position.set(0, 0.35, 0.2);
    this.scene.add(this.accentRimLight);
  }

  /**
   * Multi-part precision-machined 3D holographic emitter dais (dark anodized aluminum,
   * brushed titanium collar, glowing emitter ring, orbital rings, and 64 audio-reactive bars).
   */
  private buildEmitterDais(): void {
    const daisGroup = new THREE.Group();

    const darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x0b1325,
      metalness: 0.85,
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

    // Lower chamfered base pedestal
    const baseGeo = new THREE.CylinderGeometry(1.08, 1.24, 0.12, 64);
    const baseMesh = new THREE.Mesh(baseGeo, darkMetalMat);
    baseMesh.position.y = 0.06;
    baseMesh.receiveShadow = true;
    daisGroup.add(baseMesh);

    // Mid stepped projector collar
    const collarGeo = new THREE.CylinderGeometry(0.92, 1.03, 0.08, 64);
    const collarMesh = new THREE.Mesh(collarGeo, brushedCollarMat);
    collarMesh.position.y = 0.15;
    daisGroup.add(collarMesh);

    // Glowing cyan perimeter LED channel ring
    const trimRingGeo = new THREE.TorusGeometry(0.93, 0.012, 16, 96);
    const trimRing = new THREE.Mesh(trimRingGeo, this.daisGlowMat);
    trimRing.rotation.x = Math.PI / 2;
    trimRing.position.y = 0.195;
    daisGroup.add(trimRing);

    // Inner recessed emitter lens deck
    const lensGeo = new THREE.CylinderGeometry(0.84, 0.86, 0.03, 64);
    const lensMesh = new THREE.Mesh(
      lensGeo,
      new THREE.MeshStandardMaterial({
        color: 0x040b18,
        metalness: 0.5,
        roughness: 0.14,
      })
    );
    lensMesh.position.y = 0.205;
    daisGroup.add(lensMesh);

    // Custom GLSL holographic projection disc hovering flush above lens deck
    const discGeo = new THREE.CircleGeometry(0.86, 72);
    this.discMat = createDaisDiscMaterial(this.settings.hologramTint);
    const discMesh = new THREE.Mesh(discGeo, this.discMat);
    discMesh.rotation.x = -Math.PI / 2;
    discMesh.position.y = DAIS_TOP_Y + 0.008;
    daisGroup.add(discMesh);

    // Floor contact halo plane extending softly outward
    const floorHaloGeo = new THREE.RingGeometry(1.18, 2.35, 64);
    const floorHaloMat = new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0.06,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const floorHalo = new THREE.Mesh(floorHaloGeo, floorHaloMat);
    floorHalo.rotation.x = -Math.PI / 2;
    floorHalo.position.y = 0.004;
    daisGroup.add(floorHalo);

    // Counter-rotating floating orbital data rings
    const outerArcGeo = new THREE.TorusGeometry(1.16, 0.007, 8, 96, Math.PI * 1.45);
    const outerArc = new THREE.Mesh(outerArcGeo, this.daisGlowMat);
    outerArc.rotation.x = Math.PI / 2;
    this.outerRingGroup.add(outerArc);

    const outerArc2 = new THREE.Mesh(
      new THREE.TorusGeometry(1.22, 0.004, 8, 96, Math.PI * 0.72),
      this.daisGlowMat
    );
    outerArc2.rotation.x = Math.PI / 2;
    outerArc2.rotation.z = Math.PI * 0.4;
    this.outerRingGroup.add(outerArc2);
    this.outerRingGroup.position.y = 0.28;
    daisGroup.add(this.outerRingGroup);

    const innerArcGeo = new THREE.TorusGeometry(0.96, 0.005, 8, 96, Math.PI * 1.15);
    const innerArc = new THREE.Mesh(innerArcGeo, this.daisGlowMat);
    innerArc.rotation.x = Math.PI / 2;
    this.innerRingGroup.add(innerArc);
    this.innerRingGroup.position.y = 0.36;
    daisGroup.add(this.innerRingGroup);

    // 64 audio-reactive frequency equalizer bars around the dais perimeter (InstancedMesh)
    const barGeo = new THREE.BoxGeometry(0.022, 0.22, 0.022);
    barGeo.translate(0, 0.11, 0);
    const barMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.78,
      blending: THREE.AdditiveBlending,
    });
    this.eqBars = new THREE.InstancedMesh(barGeo, barMat, EQ_BAR_COUNT);
    this.eqBars.frustumCulled = false;
    this.updateEqBars(new Float32Array(32), 0.04);
    daisGroup.add(this.eqBars);

    this.scene.add(daisGroup);
  }

  private updateEqBars(spectrum: Float32Array, idlePulse: number): void {
    const radius = 0.99;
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
        specVal * 1.65;

      _dummy.position.set(Math.cos(angle) * radius, baseY, Math.sin(angle) * radius);
      _dummy.rotation.set(0, -angle, 0);
      _dummy.scale.set(1, Math.max(0.08, wave), 1);
      _dummy.updateMatrix();
      this.eqBars.setMatrixAt(i, _dummy.matrix);
    }
    this.eqBars.instanceMatrix.needsUpdate = true;
  }

  private buildHologramVolume(): void {
    // Rising volumetric beam cone from emitter deck
    const beamGeo = new THREE.CylinderGeometry(1.06, 0.78, 1.95, 48, 1, true);
    this.beamMat = createBeamConeMaterial(this.settings.hologramTint);
    const beamMesh = new THREE.Mesh(beamGeo, this.beamMat);
    beamMesh.position.y = DAIS_TOP_Y + 0.96;
    this.hologramRoot.add(beamMesh);

    // Sweeping horizontal holographic scan ring
    const scanGeo = new THREE.PlaneGeometry(1.9, 1.9);
    this.scanRingMat = createScanRingMaterial(this.settings.hologramTint);
    this.scanRingMesh = new THREE.Mesh(scanGeo, this.scanRingMat);
    this.scanRingMesh.rotation.x = -Math.PI / 2;
    this.scanRingMesh.position.y = 1.0;
    this.hologramRoot.add(this.scanRingMesh);
  }

  private buildPortraitFallback(): void {
    const loader = new THREE.TextureLoader();
    const tex = loader.load(portraitUrl);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    // 3:4 portrait aspect matching generated image
    const planeGeo = new THREE.PlaneGeometry(1.42, 1.89, 24, 32);
    this.portraitMat = createPortraitHologramMaterial(tex, this.settings.hologramTint);
    this.portraitMesh = new THREE.Mesh(planeGeo, this.portraitMat);
    this.portraitMesh.position.set(0, DAIS_TOP_Y + 0.98, 0);
    this.hologramRoot.add(this.portraitMesh);
  }

  private buildParticles(): void {
    const positions = new Float32Array(MAX_PARTICLES * 3);
    const scales = new Float32Array(MAX_PARTICLES);
    const speeds = new Float32Array(MAX_PARTICLES);
    const phases = new Float32Array(MAX_PARTICLES);

    for (let i = 0; i < MAX_PARTICLES; i++) {
      const r = 0.55 + Math.random() * 1.35;
      const theta = Math.random() * Math.PI * 2;
      positions[i * 3] = Math.cos(theta) * r;
      positions[i * 3 + 1] = Math.random() * 3.0;
      positions[i * 3 + 2] = Math.sin(theta) * r;
      scales[i] = 0.5 + Math.random() * 1.35;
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
    this.hologramRoot.add(this.particlePoints);
  }

  private async tryAutoLoadDefaultVrm(): Promise<void> {
    try {
      const res = await fetch("/models/aura.vrm", { method: "HEAD" });
      if (!res.ok) return;
      const contentType = res.headers.get("content-type") || "";
      // Ignore Vite SPA fallback HTML responses
      if (contentType.includes("text/html")) return;
      await this.loadVrmFromUrl("/models/aura.vrm", "aura.vrm");
    } catch {
      // No default VRM file bundled; stay on holographic portrait projection cleanly
    }
  }

  public async loadVrmFromFile(file: File): Promise<VrmModelInfo> {
    if (!file.name.toLowerCase().endsWith(".vrm")) {
      throw new Error("Please select a valid .vrm avatar file (VRM 1.0 or VRM 0.x).");
    }
    const objUrl = URL.createObjectURL(file);
    try {
      const info = await this.loadVrmFromUrl(objUrl, file.name, file.size, true);
      return info;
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
      throw new Error("Scene disposed during avatar loading.");
    }

    // Remove previous VRM cleanly
    this.clearVrmInternal();

    this.loadedVrm = loaded;
    if (isObjectUrl) this.vrmObjectUrl = url;
    this.expressionController.attach(loaded.vrm);

    // Offset inside vrmPivot so scaling expands from feet flush on the dais
    loaded.vrm.scene.position.y -= DAIS_TOP_Y;
    this.vrmPivot.add(loaded.vrm.scene);
    this.portraitMesh.visible = false;
    this.applySettings(this.settings);
    this.callbacks.onAvatarModeChange("vrm", loaded.info);
    return loaded.info;
  }

  private clearVrmInternal(): void {
    if (this.loadedVrm) {
      this.vrmPivot.remove(this.loadedVrm.vrm.scene);
      this.loadedVrm.dispose();
      this.loadedVrm = null;
      this.expressionController.attach(null);
    }
    if (this.vrmObjectUrl) {
      URL.revokeObjectURL(this.vrmObjectUrl);
      this.vrmObjectUrl = null;
    }
  }

  public clearVrm(): void {
    this.clearVrmInternal();
    this.portraitMesh.visible = true;
    this.callbacks.onAvatarModeChange("hologram-portrait", null);
  }

  public resetCamera(): void {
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

  public applySettings(next: AuraSettings): void {
    this.settings = { ...next };
    const palette = getHologramPalette(next.hologramTint);

    if (this.portraitMat) {
      this.portraitMat.uniforms.uOpacity.value = next.hologramOpacity;
      this.portraitMat.uniforms.uGlow.value = next.glowIntensity;
      this.portraitMat.uniforms.uPrimaryColor.value.copy(palette.primary);
      this.portraitMat.uniforms.uSecondaryColor.value.copy(palette.secondary);
    }
    if (this.beamMat) {
      this.beamMat.uniforms.uGlow.value = next.glowIntensity;
      this.beamMat.uniforms.uColor.value.copy(palette.primary);
    }
    if (this.discMat) {
      this.discMat.uniforms.uGlow.value = next.glowIntensity;
      this.discMat.uniforms.uPrimary.value.copy(palette.primary);
      this.discMat.uniforms.uSecondary.value.copy(palette.secondary);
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
    }
    if (this.bloomPass) {
      this.bloomPass.strength = next.bloomIntensity * 0.5;
    }

    // Apply scale to avatar container (keeps dais size consistent and feet grounded)
    if (this.portraitMesh) {
      this.portraitMesh.scale.setScalar(next.avatarScale);
      this.portraitMesh.position.y = DAIS_TOP_Y + 0.98 * next.avatarScale;
    }
    this.vrmPivot.scale.setScalar(next.avatarScale);

    // Adjust pixel ratio based on renderQuality setting on hardware GPUs
    if (this.renderer && !this.isSoftwareGl) {
      const baseDpr = Math.min(window.devicePixelRatio || 1, 2);
      const qFactor = next.renderQuality === "performance" ? 0.85 : next.renderQuality === "high" ? 1.0 : 0.92;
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
    if (this.composer) {
      this.composer.setSize(width, height);
    }
    if (this.bloomPass) {
      this.bloomPass.resolution.set(width, height);
    }
    if (this.particleMat) {
      this.particleMat.uniforms.uPixelRatio.value = this.renderer.getPixelRatio();
    }
  }

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
  };

  private handleContextRestored = (): void => {
    this.lastTime = performance.now();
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
    // Optional 30 FPS cap on hardware GPUs when configured by user
    if (!this.isSoftwareGl && this.settings.targetFps === 30) {
      if (now - this.lastRenderTimestamp < 31) {
        this.scheduleNextFrame();
        return;
      }
    }
    this.lastRenderTimestamp = now;

    const dt = Math.min(0.1, Math.max(0.001, (now - this.lastTime) / 1000));
    this.lastTime = now;
    this.elapsed += dt;

    // Sample live audio lip-sync frame from AURA's voice output
    const lipSync = this.getLipSync(dt);
    this.callbacks.onLipSyncFrame?.(lipSync);

    // Combine AURA speaking energy with subtle listening mic reactivity for environment rings
    const envAudio = lipSync.isSpeaking
      ? lipSync.volume
      : this.assistantState === "listening"
      ? this.micLevel * 0.45
      : 0;
    this.smoothedAudio += (envAudio - this.smoothedAudio) * (1 - Math.exp(-14 * dt));

    // Smooth state color shift (cyan=ready/speaking, sky-indigo=thinking, mint-cyan=listening, amber=error)
    if (this.assistantState === "thinking") _targetStateColor.setHex(0x6366f1);
    else if (this.assistantState === "listening") _targetStateColor.setHex(0x38bdf8);
    else if (this.assistantState === "error") _targetStateColor.setHex(0xf59e0b);
    else _targetStateColor.setHex(getHologramPalette(this.settings.hologramTint).primary.getHex());

    _stateColor.lerp(_targetStateColor, 1 - Math.exp(-4 * dt));
    _tintColor.copy(_stateColor);

    // Update shaders
    const animSpeed = 0.65 + this.settings.animationIntensity * 0.35;
    this.portraitMat.uniforms.uTime.value = this.elapsed * animSpeed;
    this.portraitMat.uniforms.uAudio.value = lipSync.isSpeaking ? lipSync.volume : 0;
    this.portraitMat.uniforms.uSpeaking.value = lipSync.isSpeaking ? 1 : 0;
    this.portraitMat.uniforms.uStateTint.value.copy(_stateColor);

    this.beamMat.uniforms.uTime.value = this.elapsed;
    this.beamMat.uniforms.uAudio.value = this.smoothedAudio;

    this.discMat.uniforms.uTime.value = this.elapsed;
    this.discMat.uniforms.uAudio.value = this.smoothedAudio;

    this.scanRingMat.uniforms.uTime.value = this.elapsed;
    this.scanRingMat.uniforms.uAudio.value = this.smoothedAudio;
    this.scanRingMesh.position.y = DAIS_TOP_Y + 0.1 + ((this.elapsed * 0.42) % 1.85);

    this.particleMat.uniforms.uTime.value = this.elapsed;
    this.particleMat.uniforms.uAudio.value = this.smoothedAudio;

    this.accentRimLight.color.copy(_stateColor);
    this.accentRimLight.intensity = 1.9 + this.smoothedAudio * 2.2;

    // Gentle orbital ring rotation
    this.outerRingGroup.rotation.y = this.elapsed * 0.22 * animSpeed;
    this.innerRingGroup.rotation.y = -this.elapsed * 0.36 * animSpeed;
    this.innerRingGroup.position.y = 0.34 + Math.sin(this.elapsed * 1.4) * 0.02 + this.smoothedAudio * 0.05;

    // Update 64 audio-reactive EQ bars
    const idleWave = 0.06 + (this.assistantState === "thinking" ? 0.16 : 0.03);
    this.updateEqBars(lipSync.spectrum, idleWave);

    // Subtle holographic portrait parallax & speaking bob (fallback mode)
    if (this.portraitMesh.visible) {
      const targetRotY = this.pointerX * 0.065;
      const targetRotX = this.pointerY * 0.025;
      this.portraitMesh.rotation.y += (targetRotY - this.portraitMesh.rotation.y) * (1 - Math.exp(-3.5 * dt));
      this.portraitMesh.rotation.x += (targetRotX - this.portraitMesh.rotation.x) * (1 - Math.exp(-3.5 * dt));
    }

    // Update loaded VRM 1.0 avatar animation & lip sync
    if (this.loadedVrm) {
      this.expressionController.update(
        dt,
        this.assistantState,
        this.expressionHint,
        lipSync,
        this.settings.animationIntensity,
        this.pointerX,
        this.pointerY
      );
      applyHologramLookToVrm(
        this.loadedVrm,
        _tintColor,
        this.settings.hologramOpacity,
        this.settings.glowIntensity,
        lipSync.isSpeaking ? lipSync.volume : 0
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

    this.clearVrmInternal();
    this.controls?.dispose();

    if (this.renderer) {
      const canvas = this.renderer.domElement;
      canvas.removeEventListener("webglcontextlost", this.handleContextLost);
      canvas.removeEventListener("webglcontextrestored", this.handleContextRestored);
    }

    this.scene?.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else if (mat) mat.dispose();
    });

    this.composer?.dispose();
    this.renderer?.dispose();
    if (this.renderer?.domElement?.parentNode) {
      this.renderer.domElement.parentNode.removeChild(this.renderer.domElement);
    }
  }
}
