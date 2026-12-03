import {
  AfterViewInit,
  Component,
  ElementRef,
  NgZone,
  OnDestroy,
  ViewChild,
  inject,
} from '@angular/core';
import type * as THREE from 'three';

import { LandingPage } from '../landing_page/landing_page';

const PORTRAIT_RADIUS = 0.82;
const MAX_FRAME_DELTA = 0.05;
const REVEAL_DURATION = 1.5;
const PORTRAIT_FINAL_SCALE = 1.5;

@Component({
  selector: 'app-home-page',
  imports: [LandingPage],
  templateUrl: './home_page.html',
  styleUrl: './home_page.css',
})
export class HomePage implements AfterViewInit, OnDestroy {
  @ViewChild('page') private pageRef!: ElementRef<HTMLElement>;
  @ViewChild('portraitScene') private portraitSceneRef!: ElementRef<HTMLDivElement>;
  @ViewChild('portraitFallback') private fallbackRef!: ElementRef<HTMLParagraphElement>;

  private readonly zone = inject(NgZone);
  greetingVisible = false;
  private renderer: THREE.WebGLRenderer | undefined;
  private scene: THREE.Scene | undefined;
  private camera: THREE.PerspectiveCamera | undefined;
  private portraitGroup: THREE.Group | undefined;
  private faceModel: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial> | undefined;
  private portraitTexture: THREE.Texture | undefined;
  private resizeObserver: ResizeObserver | undefined;
  private frameId: number | undefined;
  private lastFrameTime = 0;
  private revealElapsed = 0;
  private portraitFinalScale = PORTRAIT_FINAL_SCALE;
  private destroyed = false;
  private revealRequested = false;
  private revealActive = false;
  private targetTiltX = 0;
  private targetTiltZ = 0;
  private currentTiltX = 0;
  private currentTiltZ = 0;

  ngAfterViewInit(): void {
    void this.initialize();
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('resize', this.handleResize);
      this.pageRef?.nativeElement.removeEventListener('pointermove', this.handlePointerMove);
      this.pageRef?.nativeElement.removeEventListener('pointerleave', this.handlePointerLeave);
      this.resizeObserver?.disconnect();
      if (this.frameId !== undefined) {
        window.cancelAnimationFrame(this.frameId);
      }
    }

    this.faceModel?.geometry.dispose();
    this.faceModel?.material.dispose();
    this.portraitTexture?.dispose();
    this.renderer?.dispose();
    this.renderer?.domElement.remove();
  }

  onThirdBounce(): void {
    this.revealRequested = true;
    if (this.portraitGroup) {
      this.startReveal();
    }
    this.zone.run(() => {
      this.greetingVisible = true;
    });
  }

  private async initialize(): Promise<void> {
    if (typeof window === 'undefined') {
      return;
    }

    if (
      typeof window.WebGLRenderingContext === 'undefined' &&
      typeof window.WebGL2RenderingContext === 'undefined'
    ) {
      this.showFallback('WebGL is unavailable for the 3D portrait.');
      return;
    }

    let three: typeof import('three');
    try {
      three = await import('three');
    } catch (error) {
      this.showFallback('Unable to load Three.js for the portrait.', error);
      return;
    }

    if (this.destroyed || !this.initializeScene(three)) {
      return;
    }

    this.zone.runOutsideAngular(() => {
      this.pageRef.nativeElement.addEventListener('pointermove', this.handlePointerMove);
      this.pageRef.nativeElement.addEventListener('pointerleave', this.handlePointerLeave);
    });
    window.addEventListener('resize', this.handleResize);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(this.handleResize);
      this.resizeObserver.observe(this.portraitSceneRef.nativeElement);
    }
    this.handleResize();
    this.loadPortrait(three);
  }

  private initializeScene(three: typeof import('three')): boolean {
    try {
      this.renderer = new three.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: 'high-performance',
      });
    } catch (error) {
      this.showFallback('Unable to initialize the 3D portrait renderer.', error);
      return false;
    }

    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.5));
    this.renderer.outputColorSpace = three.SRGBColorSpace;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.domElement.style.display = 'block';
    this.portraitSceneRef.nativeElement.replaceChildren(this.renderer.domElement);

    this.scene = new three.Scene();
    this.camera = new three.PerspectiveCamera(38, 1, 0.1, 100);
    this.camera.position.set(0, 0, 8.2);
    this.camera.lookAt(0, 0, 0);
    return true;
  }

  private loadPortrait(three: typeof import('three')): void {
    new three.TextureLoader().load(
      '/images/deepti-portrait.png',
      (texture) => {
        if (this.destroyed || !this.scene) {
          texture.dispose();
          return;
        }

        texture.colorSpace = three.SRGBColorSpace;
        texture.magFilter = three.LinearFilter;
        texture.minFilter = three.LinearMipmapLinearFilter;
        texture.anisotropy = Math.min(this.renderer?.capabilities.getMaxAnisotropy() ?? 1, 8);
        texture.repeat.set(400 / 1365, 400 / 768);
        texture.offset.set(460 / 1365, 1 - 500 / 768);

        const geometry = new three.CircleGeometry(PORTRAIT_RADIUS, 96);
        const positions = geometry.getAttribute('position');
        for (let index = 0; index < positions.count; index += 1) {
          const x = positions.getX(index) / PORTRAIT_RADIUS;
          const y = positions.getY(index) / PORTRAIT_RADIUS;
          positions.setZ(index, 0.12 * Math.sqrt(Math.max(0, 1 - x * x - y * y)));
        }
        geometry.scale(1, 1.12, 1);
        geometry.computeVertexNormals();

        this.portraitTexture = texture;
        this.faceModel = new three.Mesh(
          geometry,
          new three.MeshBasicMaterial({
            map: texture,
            side: three.DoubleSide,
          }),
        );
        this.faceModel.rotation.x = 0.1;

        this.portraitGroup = new three.Group();
        this.portraitGroup.visible = false;
        this.portraitGroup.add(this.faceModel);
        this.scene.add(this.portraitGroup);

        if (this.revealRequested) {
          this.startReveal();
        } else {
          this.renderScene();
        }
      },
      undefined,
      (error) => {
        if (!this.destroyed) {
          this.showFallback('Unable to load the portrait image.', error);
        }
      },
    );
  }

  private startReveal(): void {
    if (!this.portraitGroup) {
      return;
    }

    this.portraitGroup.visible = true;
    this.portraitGroup.position.set(0, 0, 0.2);
    this.portraitGroup.scale.setScalar(0.04);
    this.revealElapsed = 0;
    this.revealActive = true;
    this.requestAnimation();
  }

  private readonly handleResize = (): void => {
    if (!this.renderer || !this.camera) {
      return;
    }

    const host = this.portraitSceneRef.nativeElement;
    const width = Math.max(host.clientWidth || window.innerWidth, 1);
    const height = Math.max(host.clientHeight || window.innerHeight, 1);
    this.renderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const viewHeight =
      2 * this.camera.position.z * Math.tan((this.camera.fov * Math.PI) / 360);
    this.portraitFinalScale = Math.min(
      PORTRAIT_FINAL_SCALE,
      (viewHeight * this.camera.aspect * 0.92) / (2 * PORTRAIT_RADIUS),
    );
    this.renderScene();
  };

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (!this.revealRequested) {
      return;
    }

    const bounds = this.pageRef.nativeElement.getBoundingClientRect();
    if (bounds.width === 0 || bounds.height === 0) {
      return;
    }

    this.targetTiltZ = -((event.clientX - bounds.left) / bounds.width * 2 - 1) * 0.08;
    this.targetTiltX = (1 - (event.clientY - bounds.top) / bounds.height * 2) * 0.07;
    this.requestAnimation();
  };

  private readonly handlePointerLeave = (): void => {
    this.targetTiltX = 0;
    this.targetTiltZ = 0;
    this.requestAnimation();
  };

  private requestAnimation(): void {
    if (typeof window === 'undefined' || this.frameId !== undefined || !this.renderer) {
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

    this.updatePortrait(delta);
    this.renderScene();

    if (this.revealActive || this.pointerIsSettling()) {
      this.frameId = window.requestAnimationFrame(this.animate);
    } else {
      this.frameId = undefined;
    }
  };

  private updatePortrait(delta: number): void {
    if (!this.portraitGroup) {
      return;
    }

    if (this.revealActive) {
      this.revealElapsed += delta;
      const progress = Math.min(this.revealElapsed / REVEAL_DURATION, 1);
      const easedProgress = progress * progress * (3 - 2 * progress);
      this.portraitGroup.scale.setScalar(0.04 + easedProgress * (this.portraitFinalScale - 0.04));
      if (progress === 1) {
        this.revealActive = false;
      }
    }

    const easing = 1 - Math.exp(-delta * 5);
    this.currentTiltX += (this.targetTiltX - this.currentTiltX) * easing;
    this.currentTiltZ += (this.targetTiltZ - this.currentTiltZ) * easing;
    this.portraitGroup.rotation.set(0.1 + this.currentTiltX, 0, this.currentTiltZ);
  }

  private showFallback(message: string, error?: unknown): void {
    console.error(message, error);
    this.fallbackRef.nativeElement.textContent = message;
    this.fallbackRef.nativeElement.hidden = false;
  }

  private renderScene(): void {
    if (this.renderer && this.scene && this.camera) {
      this.renderer.render(this.scene, this.camera);
    }
  }
}
