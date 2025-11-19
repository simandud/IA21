/**
 * AR Engine - Core AR functionality using Three.js and WebXR
 */

import * as THREE from 'three';

class AREngine {
  constructor() {
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.arSession = null;
    this.hitTestSource = null;
    this.hitTestSourceRequested = false;
    this.reticle = null;
    this.arObjects = new Map();
    this.animationFrameId = null;
    this.isARSupported = false;
    this.currentLocation = { latitude: 0, longitude: 0 };
    this.deviceOrientation = { alpha: 0, beta: 0, gamma: 0 };
  }

  /**
   * Initialize AR Engine
   */
  async initialize() {
    try {
      console.log('Initializing AR Engine...');

      // Check for WebXR support
      if ('xr' in navigator) {
        this.isARSupported = await navigator.xr.isSessionSupported('immersive-ar');
        console.log('AR Support:', this.isARSupported);
      }

      // Initialize Three.js scene
      this.initializeScene();

      // Request geolocation permission
      await this.initializeGeolocation();

      // Request device orientation permission
      await this.initializeDeviceOrientation();

      console.log('AR Engine initialized successfully');
      return true;
    } catch (error) {
      console.error('Error initializing AR Engine:', error);
      throw error;
    }
  }

  /**
   * Initialize Three.js scene
   */
  initializeScene() {
    // Create scene
    this.scene = new THREE.Scene();

    // Create camera
    this.camera = new THREE.PerspectiveCamera(
      70,
      window.innerWidth / window.innerHeight,
      0.01,
      1000
    );

    // Create renderer
    const canvas = document.getElementById('ar-canvas');
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
    });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.xr.enabled = true;

    // Add lights
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
    this.scene.add(ambientLight);

    const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
    directionalLight.position.set(5, 10, 7.5);
    this.scene.add(directionalLight);

    // Create reticle (placement indicator)
    this.createReticle();

    // Handle window resize
    window.addEventListener('resize', () => this.onWindowResize());
  }

  /**
   * Create AR reticle for object placement
   */
  createReticle() {
    const geometry = new THREE.RingGeometry(0.15, 0.2, 32).rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({ color: 0x6366f1 });
    this.reticle = new THREE.Mesh(geometry, material);
    this.reticle.matrixAutoUpdate = false;
    this.reticle.visible = false;
    this.scene.add(this.reticle);
  }

  /**
   * Initialize geolocation tracking
   */
  async initializeGeolocation() {
    return new Promise((resolve, reject) => {
      if ('geolocation' in navigator) {
        navigator.geolocation.getCurrentPosition(
          (position) => {
            this.currentLocation = {
              latitude: position.coords.latitude,
              longitude: position.coords.longitude,
            };
            console.log('Initial location:', this.currentLocation);

            // Watch position
            navigator.geolocation.watchPosition(
              (pos) => {
                this.currentLocation = {
                  latitude: pos.coords.latitude,
                  longitude: pos.coords.longitude,
                };
                this.onLocationUpdate(this.currentLocation);
              },
              (error) => console.error('Geolocation error:', error),
              {
                enableHighAccuracy: true,
                maximumAge: 0,
                timeout: 5000,
              }
            );

            resolve();
          },
          (error) => {
            console.error('Geolocation permission denied:', error);
            reject(error);
          }
        );
      } else {
        reject(new Error('Geolocation not supported'));
      }
    });
  }

  /**
   * Initialize device orientation tracking
   */
  async initializeDeviceOrientation() {
    return new Promise((resolve) => {
      if (window.DeviceOrientationEvent) {
        // Request permission on iOS 13+
        if (typeof DeviceOrientationEvent.requestPermission === 'function') {
          DeviceOrientationEvent.requestPermission()
            .then((permissionState) => {
              if (permissionState === 'granted') {
                window.addEventListener('deviceorientation', (event) => {
                  this.onDeviceOrientation(event);
                });
              }
              resolve();
            })
            .catch(console.error);
        } else {
          // Non-iOS
          window.addEventListener('deviceorientation', (event) => {
            this.onDeviceOrientation(event);
          });
          resolve();
        }
      } else {
        console.warn('Device orientation not supported');
        resolve();
      }
    });
  }

  /**
   * Start AR Session
   */
  async startARSession() {
    if (!this.isARSupported) {
      throw new Error('AR not supported on this device');
    }

    try {
      const session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test'],
        optionalFeatures: ['dom-overlay', 'light-estimation'],
        domOverlay: { root: document.getElementById('ar-view') },
      });

      this.arSession = session;
      await this.renderer.xr.setSession(session);

      session.addEventListener('end', () => this.onARSessionEnd());

      // Start render loop
      this.renderer.setAnimationLoop((timestamp, frame) => {
        this.onXRFrame(timestamp, frame);
      });

      console.log('AR Session started');
      return true;
    } catch (error) {
      console.error('Error starting AR session:', error);
      throw error;
    }
  }

  /**
   * Handle XR frame updates
   */
  onXRFrame(timestamp, frame) {
    if (!frame) return;

    const session = frame.session;
    const referenceSpace = this.renderer.xr.getReferenceSpace();

    // Request hit test source
    if (!this.hitTestSourceRequested) {
      session.requestReferenceSpace('viewer').then((referenceSpace) => {
        session.requestHitTestSource({ space: referenceSpace }).then((source) => {
          this.hitTestSource = source;
        });
      });

      session.addEventListener('end', () => {
        this.hitTestSourceRequested = false;
        this.hitTestSource = null;
      });

      this.hitTestSourceRequested = true;
    }

    // Perform hit test
    if (this.hitTestSource) {
      const hitTestResults = frame.getHitTestResults(this.hitTestSource);

      if (hitTestResults.length > 0) {
        const hit = hitTestResults[0];
        const pose = hit.getPose(referenceSpace);

        if (pose) {
          this.reticle.visible = true;
          this.reticle.matrix.fromArray(pose.transform.matrix);
        }
      } else {
        this.reticle.visible = false;
      }
    }

    // Render scene
    this.renderer.render(this.scene, this.camera);
  }

  /**
   * Place AR object at reticle position
   */
  placeARObject(objectData) {
    if (!this.reticle.visible) {
      console.warn('Cannot place object - no valid surface detected');
      return null;
    }

    const object = this.createARObject(objectData);
    object.position.setFromMatrixPosition(this.reticle.matrix);
    this.scene.add(object);

    const objectId = `ar-obj-${Date.now()}`;
    this.arObjects.set(objectId, object);

    console.log('AR object placed:', objectId);
    return objectId;
  }

  /**
   * Create AR object from data
   */
  createARObject(data) {
    // Simple cube for now - in production, load from model URL
    const geometry = new THREE.BoxGeometry(0.2, 0.2, 0.2);
    const material = new THREE.MeshStandardMaterial({
      color: data.color || 0x6366f1,
      metalness: 0.3,
      roughness: 0.6,
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData = data;

    return mesh;
  }

  /**
   * Load 3D model from URL
   */
  async load3DModel(modelUrl) {
    // Placeholder - implement with GLTFLoader
    console.log('Loading 3D model:', modelUrl);
    // In production: use THREE.GLTFLoader
    return this.createARObject({ modelUrl });
  }

  /**
   * Remove AR object
   */
  removeARObject(objectId) {
    const object = this.arObjects.get(objectId);
    if (object) {
      this.scene.remove(object);
      this.arObjects.delete(objectId);
      console.log('AR object removed:', objectId);
    }
  }

  /**
   * Animate AR object
   */
  animateARObject(objectId, animation) {
    const object = this.arObjects.get(objectId);
    if (!object) return;

    switch (animation.type) {
      case 'rotate':
        object.rotation.y += animation.speed || 0.01;
        break;
      case 'float':
        object.position.y += Math.sin(Date.now() * 0.001) * 0.001;
        break;
      case 'pulse':
        const scale = 1 + Math.sin(Date.now() * 0.003) * 0.1;
        object.scale.set(scale, scale, scale);
        break;
    }
  }

  /**
   * Handle location updates
   */
  onLocationUpdate(location) {
    this.currentLocation = location;
    // Dispatch custom event
    window.dispatchEvent(
      new CustomEvent('locationupdate', { detail: location })
    );
  }

  /**
   * Handle device orientation updates
   */
  onDeviceOrientation(event) {
    this.deviceOrientation = {
      alpha: event.alpha || 0,
      beta: event.beta || 0,
      gamma: event.gamma || 0,
    };

    // Update camera orientation in non-AR mode
    if (!this.arSession) {
      const alpha = THREE.MathUtils.degToRad(event.alpha || 0);
      const beta = THREE.MathUtils.degToRad(event.beta || 0);
      const gamma = THREE.MathUtils.degToRad(event.gamma || 0);

      this.camera.rotation.set(beta, alpha, gamma);
    }
  }

  /**
   * Handle AR session end
   */
  onARSessionEnd() {
    this.arSession = null;
    this.hitTestSource = null;
    this.hitTestSourceRequested = false;
    console.log('AR Session ended');
  }

  /**
   * Handle window resize
   */
  onWindowResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  /**
   * Get current location
   */
  getCurrentLocation() {
    return this.currentLocation;
  }

  /**
   * Get device orientation
   */
  getDeviceOrientation() {
    return this.deviceOrientation;
  }

  /**
   * Cleanup
   */
  dispose() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }

    if (this.arSession) {
      this.arSession.end();
    }

    this.arObjects.forEach((object) => {
      this.scene.remove(object);
    });
    this.arObjects.clear();

    this.renderer.dispose();
  }
}

export default AREngine;
