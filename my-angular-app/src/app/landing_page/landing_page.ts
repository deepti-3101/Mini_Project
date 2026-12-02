import {
  AfterViewInit,
  Component,
  ElementRef,
  NgZone,
  OnDestroy,
  ViewChild,
  inject,
  output,
} from '@angular/core';
import type * as THREE from 'three';

const INITIAL_HEIGHT = 4.2;
const INITIAL_GRAVITY = 5.2;
const FIRST_BOUNCE_RESTITUTION = 0.84;
const RESTITUTION = 0.72;
const STOP_SPEED = 0.55;
const MAX_BOUNCES = 3;
const BALL_RADIUS = 0.14;
const REVEAL_ASCENT_TRIGGER_HEIGHT = 0.32;
const CAMERA_FOLLOW_OFFSET_Y = 3.7 - BALL_RADIUS;
const CAMERA_FOLLOW_RESPONSE = 4;
const CAMERA_ENTRY_START_Y = 5;
const CAMERA_ENTRY_DURATION = 0.9;
const CAMERA_OFFSET_Y = 0.8;
const CAMERA_OFFSET_Z = 8.7;
const CAMERA_FOCUS_Y = 0.5;
const MAX_FRAME_DELTA = 0.05;
const RIPPLE_POOL_SIZE = 4;
const MAX_RIPPLE_STRENGTH = 1.6;
const RIPPLE_SURFACE_HEIGHT = 0.006;
const INITIAL_IMPACT_SPEED = Math.sqrt(2 * INITIAL_GRAVITY * INITIAL_HEIGHT);
const BALL_FADE_DURATION = 0.45;

interface Ripple {
  mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  age: number;
  duration: number;
  active: boolean;
}

@Component({
  selector: 'app-landing-page',
  imports: [],
  templateUrl: './landing_page.html',
  styleUrl: './landing_page.css',
})
export class LandingPage implements AfterViewInit, OnDestroy {
  @ViewChild('scene') private sceneRef!: ElementRef<HTMLDivElement>;
  @ViewChild('webglFallback') private fallbackRef!: ElementRef<HTMLParagraphElement>;

  readonly thirdBounce = output<void>();

  private readonly zone = inject(NgZone);
  private renderer: THREE.WebGLRenderer | undefined;
  private scene: THREE.Scene | undefined;
  private camera: THREE.PerspectiveCamera | undefined;
  private ball: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial> | undefined;
  private readonly ripples: Ripple[] = [];
  private frameId: number | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private lastFrameTime = 0;
  private destroyed = false;
  private height = INITIAL_HEIGHT;
  private velocity = 0;
  private gravity = INITIAL_GRAVITY;
  private squashAmount = 0;
  private squashAge = 0;
  private bounceCount = 0;
  private nextRippleIndex = 0;
  private settled = false;
  private revealTriggered = false;
  private cameraFollowActive = false;
  private cameraFollowFocusY = BALL_RADIUS;
  private cameraEntryActive = true;
  private cameraEntryElapsed = 0;
  private ballFading = false;
  private ballFadeElapsed = 0;
  private targetTiltX = 0;
  private targetTiltZ = 0;
  private currentTiltX = 0;
  private currentTiltZ = 0;
  private cinematicActive = false;
  private cinematicElapsed = 0;
  private cinematicStart: THREE.Vector3 | undefined;
  private cinematicTarget: THREE.Vector3 | undefined;

  ngAfterViewInit(): void {
    void this.initialize();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleResize);
      this.sceneRef?.nativeElement.removeEventListener('pointermove', this.handlePointerMove);
      this.sceneRef?.nativeElement.removeEventListener('pointerleave', this.handlePointerLeave);
      this.resizeObserver?.disconnect();
      if (this.frameId !== undefined) {
        window.cancelAnimationFrame(this.frameId);
      }
    }

    this.ball?.geometry.dispose();
    this.ball?.material.dispose();
    for (const ripple of this.ripples) {
      ripple.mesh.geometry.dispose();
      ripple.mesh.material.dispose();
    }
    this.renderer?.dispose();
    this.renderer?.domElement.remove();
  }

  private async initialize(): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    if (
      typeof window.WebGLRenderingContext === 'undefined' &&
      typeof window.WebGL2RenderingContext === 'undefined'
    ) {
      this.showWebglFallback('This browser does not support WebGL.');
      return;
    }

    let three: typeof import('three');
    try {
      three = await import('three');
    } catch (error) {
      this.showWebglFallback('Unable to load Three.js.', error);
      return;
    }

    if (this.destroyed || !this.initializeScene(three)) {
      return;
    }

    this.renderBall(0);
    this.zone.runOutsideAngular(() => {
      this.sceneRef.nativeElement.addEventListener('pointermove', this.handlePointerMove);
      this.sceneRef.nativeElement.addEventListener('pointerleave', this.handlePointerLeave);
    });
    window.addEventListener('resize', this.handleResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.handleResize);
      this.resizeObserver.observe(this.sceneRef.nativeElement);
    }
    this.handleResize();

    const prefersReducedMotion =
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (prefersReducedMotion || typeof window.requestAnimationFrame !== 'function') {
      this.height = 0;
      this.velocity = 0;
      this.settled = true;
      this.cameraEntryActive = false;
      this.camera?.position.set(0, BALL_RADIUS + 0.7, 10.5);
      this.camera?.lookAt(0, BALL_RADIUS, 0);
      this.renderBall(0);
      this.renderScene();
      return;
    }

    this.lastFrameTime = performance.now();
    this.zone.runOutsideAngular(() => {
      this.frameId = window.requestAnimationFrame(this.animate);
    });
  }

  private initializeScene(three: typeof import('three')): boolean {
    try {
      this.renderer = new three.WebGLRenderer({
        antialias: true,
        powerPreference: 'low-power',
      });
    } catch (error) {
      this.showWebglFallback('Unable to initialize the 3D landing scene.', error);
      return false;
    }

    const host = this.sceneRef.nativeElement;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.5));
    this.renderer.outputColorSpace = three.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.domElement.style.display = 'block';
    host.replaceChildren(this.renderer.domElement);

    this.scene = new three.Scene();
    this.scene.background = new three.Color(0x000000);
    this.camera = new three.PerspectiveCamera(38, 1, 0.1, 100);
    this.camera.position.set(0, CAMERA_ENTRY_START_Y, 9);
    this.camera.lookAt(0, BALL_RADIUS, 0);

    this.scene.add(new three.HemisphereLight(0xd8efff, 0x101018, 2.1));

    const keyLight = new three.DirectionalLight(0xffffff, 3.4);
    keyLight.position.set(-4, 6, 5);
    this.scene.add(keyLight);

    const rimLight = new three.PointLight(0x55caff, 18, 14);
    rimLight.position.set(3, 2.5, -2);
    this.scene.add(rimLight);

    this.ball = new three.Mesh(
      new three.SphereGeometry(BALL_RADIUS, 48, 32),
      new three.MeshPhysicalMaterial({
        color: 0xffffff,
        roughness: 0.22,
        metalness: 0.04,
        clearcoat: 0.7,
        clearcoatRoughness: 0.08,
        transparent: true,
      }),
    );
    this.scene.add(this.ball);

    for (let index = 0; index < RIPPLE_POOL_SIZE; index += 1) {
      const ripple = this.createRipple(index, three);
      this.ripples.push(ripple);
      this.scene.add(ripple.mesh);
    }

    return true;
  }

  private showWebglFallback(message: string, error?: unknown): void {
    console.error(message, error);
    this.fallbackRef.nativeElement.hidden = false;
  }

  private createRipple(index: number, three: typeof import('three')): Ripple {
    const material = new three.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: three.DoubleSide,
      uniforms: {
        uTime: { value: 0 },
        uOpacity: { value: 0 },
        uStrength: { value: 1 },
        uWaveSpeed: { value: 1.5 },
        uMaxRadius: { value: 0 },
      },
      vertexShader: `
        uniform float uTime;
        uniform float uStrength;
        uniform float uWaveSpeed;
        varying float vRadius;
        varying float vWave;

        void main() {
          vec3 point = position;
          float radius = length(point.xz);
          float phase = radius * 5.8 - uTime * uWaveSpeed;
          float wave = sin(phase);
          point.y += wave * 0.08 * uStrength * exp(-radius * 0.35);
          vRadius = radius;
          vWave = wave;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(point, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpacity;
        uniform float uWaveSpeed;
        uniform float uMaxRadius;
        varying float vRadius;
        varying float vWave;

        void main() {
          float phase = vRadius * 5.8 - uTime * uWaveSpeed;
          float bands = 1.0 - smoothstep(0.06, 0.42, abs(sin(phase)));
          float edgeFade = 1.0 - smoothstep(uMaxRadius * 0.78, uMaxRadius, vRadius);
          float alpha = bands * edgeFade * exp(-vRadius * 0.4) * uOpacity * 0.78;
          if (alpha < 0.015) discard;

          float highlight = smoothstep(-0.2, 0.8, vWave);
          vec3 color = mix(vec3(0.04, 0.28, 0.43), vec3(0.55, 0.9, 1.0), highlight);
          gl_FragColor = vec4(color, alpha);
        }
      `,
    });

    const mesh = new three.Mesh(this.createRippleGeometry(three), material);
    mesh.position.set(0, RIPPLE_SURFACE_HEIGHT + index * 0.001, 0);
    mesh.visible = false;
    mesh.frustumCulled = false;
    return { mesh, age: 0, duration: 0, active: false };
  }

  private createRippleGeometry(three: typeof import('three')): THREE.BufferGeometry {
    const segments = 64;
    const size = 7;
    const rowLength = segments + 1;
    const positions = new Float32Array(rowLength * rowLength * 3);
    const indices: number[] = [];

    for (let row = 0; row <= segments; row += 1) {
      for (let column = 0; column <= segments; column += 1) {
        const index = (row * rowLength + column) * 3;
        positions[index] = (column / segments - 0.5) * size;
        positions[index + 1] = 0;
        positions[index + 2] = (row / segments - 0.5) * size;
      }
    }

    for (let row = 0; row < segments; row += 1) {
      for (let column = 0; column < segments; column += 1) {
        const topLeft = row * rowLength + column;
        const bottomLeft = topLeft + rowLength;
        indices.push(topLeft, bottomLeft, topLeft + 1);
        indices.push(bottomLeft, bottomLeft + 1, topLeft + 1);
      }
    }

    const geometry = new three.BufferGeometry();
    geometry.setAttribute('position', new three.BufferAttribute(positions, 3));
    geometry.setIndex(indices);
    return geometry;
  }

  private readonly handleResize = (): void => {
    if (!this.renderer || !this.camera) {
      return;
    }

    const host = this.sceneRef.nativeElement;
    const width = Math.max(host.clientWidth || window.innerWidth, 1);
    const height = Math.max(host.clientHeight || window.innerHeight, 1);
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderScene();
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    const bounds = this.sceneRef.nativeElement.getBoundingClientRect();
    if (bounds.width === 0 || bounds.height === 0) {
      return;
    }

    this.targetTiltZ = -((event.clientX - bounds.left) / bounds.width * 2 - 1) * 0.12;
    this.targetTiltX = (1 - (event.clientY - bounds.top) / bounds.height * 2) * 0.1;
    this.requestAnimation();
  };

  private readonly handlePointerLeave = (): void => {
    this.targetTiltX = 0;
    this.targetTiltZ = 0;
    this.requestAnimation();
  };

  private requestAnimation(): void {
    if (typeof window === 'undefined' || this.frameId !== undefined) {
      return;
    }

    this.lastFrameTime = performance.now();
    this.zone.runOutsideAngular(() => {
      this.frameId = window.requestAnimationFrame(this.animate);
    });
  }

  private pointerIsSettling(): boolean {
    return (
      Math.abs(this.targetTiltX - this.currentTiltX) > 0.001 ||
      Math.abs(this.targetTiltZ - this.currentTiltZ) > 0.001
    );
  }

  private readonly animate = (timestamp: number): void => {
    const delta = Math.min((timestamp - this.lastFrameTime) / 1000, MAX_FRAME_DELTA);
    this.lastFrameTime = timestamp;

    this.updatePhysics(delta);
    this.updateRipples(delta);
    this.updateBallFade(delta);
    this.renderBall(delta);
    this.updatePointerMotion(delta);
    this.updateCinematicZoom(delta);
    this.renderScene();

    if (
      !this.settled ||
      this.ripples.some((ripple) => ripple.active) ||
      this.cinematicActive ||
      this.ballFading ||
      this.pointerIsSettling()
    ) {
      this.frameId = window.requestAnimationFrame(this.animate);
    } else {
      this.frameId = undefined;
    }
  };

  private updatePhysics(delta: number): void {
    if (this.settled) {
      return;
    }

    this.height += this.velocity * delta - (this.gravity * delta * delta) / 2;
    this.velocity -= this.gravity * delta;

    if (
      this.bounceCount === MAX_BOUNCES &&
      !this.revealTriggered &&
      this.velocity > 0 &&
      this.height >= REVEAL_ASCENT_TRIGGER_HEIGHT
    ) {
      this.beginRevealTransition();
    }

    if (this.height <= 0 && this.velocity < 0) {
      const impactSpeed = -this.velocity;
      this.height = 0;
      this.squashAmount = Math.min(0.32, impactSpeed * 0.04);
      this.squashAge = 0;
      this.bounceCount += 1;
      this.cameraFollowActive = true;
      const restitution =
        this.bounceCount === 1 ? FIRST_BOUNCE_RESTITUTION : RESTITUTION;
      const reboundSpeed = impactSpeed * restitution;

      if (this.revealTriggered) {
        this.velocity = 0;
        this.settled = true;
        return;
      }

      if (this.bounceCount === MAX_BOUNCES) {
        this.clearRipples();
      } else {
        this.triggerRipple(impactSpeed);
      }

      if (reboundSpeed > STOP_SPEED && this.bounceCount <= MAX_BOUNCES) {
        this.velocity = reboundSpeed;
      } else {
        this.velocity = 0;
        this.settled = true;
      }
    }
  }

  private beginRevealTransition(): void {
    if (this.revealTriggered) {
      return;
    }

    this.revealTriggered = true;
    this.clearRipples();
    this.ballFading = true;
    this.ballFadeElapsed = 0;
    this.beginCinematicZoom();
    this.thirdBounce.emit();
  }

  private updateRipples(delta: number): void {
    for (const ripple of this.ripples) {
      if (!ripple.active) {
        continue;
      }

      ripple.age += delta;
      const progress = Math.min(ripple.age / ripple.duration, 1);
      ripple.mesh.material.uniforms['uTime'].value = ripple.age;
      ripple.mesh.material.uniforms['uOpacity'].value = (1 - progress) ** 1.5;

      if (progress === 1) {
        ripple.active = false;
        ripple.mesh.visible = false;
      }
    }
  }

  private updateBallFade(delta: number): void {
    if (!this.ballFading || !this.ball) {
      return;
    }

    this.ballFadeElapsed += delta;
    const progress = Math.min(this.ballFadeElapsed / BALL_FADE_DURATION, 1);
    const easedProgress = progress * progress * (3 - 2 * progress);
    this.ball.material.opacity = 1 - easedProgress;

    if (progress === 1) {
      this.ball.visible = false;
      this.ballFading = false;
    }
  }

  private clearRipples(): void {
    for (const ripple of this.ripples) {
      ripple.active = false;
      ripple.mesh.visible = false;
      ripple.mesh.material.uniforms['uOpacity'].value = 0;
    }
  }

  private triggerRipple(impactSpeed: number): void {
    const ripple = this.ripples[this.nextRippleIndex];
    this.nextRippleIndex = (this.nextRippleIndex + 1) % this.ripples.length;

    const strength = Math.min(
      MAX_RIPPLE_STRENGTH,
      Math.max(0.35, (impactSpeed / INITIAL_IMPACT_SPEED) * MAX_RIPPLE_STRENGTH),
    );
    ripple.age = 0;
    ripple.duration = 5.2 + strength * 0.9;
    ripple.active = true;
    ripple.mesh.visible = true;
    ripple.mesh.material.uniforms['uTime'].value = 0;
    ripple.mesh.material.uniforms['uOpacity'].value = 1;
    ripple.mesh.material.uniforms['uStrength'].value = strength;
    ripple.mesh.material.uniforms['uWaveSpeed'].value = 1.1 + strength * 0.8;
    ripple.mesh.material.uniforms['uMaxRadius'].value =
      0.9 + (strength / MAX_RIPPLE_STRENGTH) * 1.9;
  }

  private beginCinematicZoom(): void {
    if (!this.camera || !this.ball) {
      return;
    }

    this.cinematicStart = this.camera.position.clone();
    this.cinematicTarget = this.ball.position
      .clone()
      .add(
        this.camera.position
          .clone()
          .set(0, CAMERA_OFFSET_Y, CAMERA_OFFSET_Z),
      );
    this.cinematicElapsed = 0;
    this.cinematicActive = true;
  }

  private updateCinematicZoom(delta: number): void {
    if (!this.camera || !this.ball) {
      return;
    }

    if (this.cinematicActive && this.cinematicStart && this.cinematicTarget) {
      this.cinematicElapsed += delta;
      const progress = Math.min(this.cinematicElapsed / 1.5, 1);
      const easedProgress = progress * progress * (3 - 2 * progress);
      this.cinematicTarget.set(
        this.ball.position.x,
        this.ball.position.y + CAMERA_OFFSET_Y,
        this.ball.position.z + CAMERA_OFFSET_Z,
      );
      this.camera.position.lerpVectors(this.cinematicStart, this.cinematicTarget, easedProgress);
      this.camera.lookAt(
        this.ball.position.x,
        this.ball.position.y + CAMERA_FOCUS_Y,
        this.ball.position.z,
      );

      if (progress === 1) {
        this.cinematicActive = false;
        this.cinematicStart = undefined;
        this.cinematicTarget = undefined;
      }
    } else if (this.cameraFollowActive && !this.revealTriggered) {
      const followAmount = 1 - Math.exp(-delta * CAMERA_FOLLOW_RESPONSE);
      this.cameraFollowFocusY +=
        (this.ball.position.y - this.cameraFollowFocusY) * followAmount;
      this.camera.position.y = this.cameraFollowFocusY + CAMERA_FOLLOW_OFFSET_Y;
      this.camera.lookAt(this.ball.position.x, this.cameraFollowFocusY, this.ball.position.z);
    } else if (this.cameraEntryActive) {
      this.cameraEntryElapsed += delta;
      const progress = Math.min(this.cameraEntryElapsed / CAMERA_ENTRY_DURATION, 1);
      const easedProgress = progress * progress * (3 - 2 * progress);
      this.camera.position.y =
        CAMERA_ENTRY_START_Y + (3.7 - CAMERA_ENTRY_START_Y) * easedProgress;
      this.camera.lookAt(0, BALL_RADIUS, 0);

      if (progress === 1) {
        this.cameraEntryActive = false;
      }
    }
  }

  private updatePointerMotion(delta: number): void {
    const easing = 1 - Math.exp(-delta * 5);
    this.currentTiltX += (this.targetTiltX - this.currentTiltX) * easing;
    this.currentTiltZ += (this.targetTiltZ - this.currentTiltZ) * easing;

    if (this.ball) {
      this.ball.rotation.set(this.currentTiltX, 0, this.currentTiltZ);
    }
  }

  private renderBall(delta: number): void {
    const ball = this.ball;
    if (!ball) {
      return;
    }

    this.squashAge += delta;
    const squash = this.squashAmount * Math.exp(-this.squashAge / 0.22);
    const liftStretch =
      this.velocity > 0 && this.squashAge > 0.15
        ? Math.min(0.14, (this.velocity / 5) * Math.min(1, (this.squashAge - 0.15) / 0.2))
        : 0;

    ball.scale.set(
      1 + squash - liftStretch * 0.3,
      1 - squash + liftStretch,
      1 + squash * 0.25,
    );
    ball.position.y = BALL_RADIUS * ball.scale.y + this.height;
  }

  private renderScene(): void {
    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }
}
