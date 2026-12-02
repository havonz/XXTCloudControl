import { screenFor, type DeviceScreen } from './screen';

interface Events {
  onTrack?: (stream: MediaStream) => void;
  onConnected?: () => void;
  onDisconnected?: () => void;
  onDataChannelOpen?: () => void;
  onClipboard?: (type: string, value: string) => void;
  onHardwareKeyboardState?: (state: object) => void;
}

export class WebRTCService {
  private screen: DeviceScreen;
  private stream?: MediaStream;
  private canvas = document.createElement('canvas');
  private timer?: number;
  private repaint = () => this.screen.draw(this.canvas);
  private fps = 15;
  private keyboard = false;

  constructor(
    _socket: unknown,
    id: string,
    _password: string,
    private events: Events,
  ) {
    this.screen = screenFor(id);
    this.canvas.width = 320;
    this.canvas.height = 600;
  }
  async startStream(options: { fps?: number; resolution?: number } = {}) {
    this.fps = options.fps || this.fps;
    await this.setResolution(options.resolution || 0.6);
    this.stream = this.canvas.captureStream(this.fps);
    this.screen.listeners.add(this.repaint);
    this.events.onTrack?.(this.stream);
    this.events.onConnected?.();
    this.events.onDataChannelOpen?.();
    this.repaint();
    this.timer = window.setInterval(this.repaint, 1000);
  }
  async stopStream() {
    this.cleanup();
    this.events.onDisconnected?.();
  }
  cleanup() {
    clearInterval(this.timer);
    this.screen.listeners.delete(this.repaint);
    for (const track of this.stream?.getTracks() || []) track.stop();
    this.stream = undefined;
  }
  async setResolution(resolution: number) {
    this.canvas.width = Math.max(96, Math.round(640 * Math.min(1, resolution)));
    this.canvas.height = Math.round((this.canvas.width * 600) / 320);
    this.repaint();
  }
  async setFrameRate(fps: number) {
    this.fps = fps;
    const track = this.stream?.getVideoTracks()[0];
    if (track) await track.applyConstraints({ frameRate: { ideal: fps } }).catch(() => {});
  }
  sendTouchCommand(action: string, x: number, y: number) {
    this.screen.touch(action, x, y);
  }
  sendKeyCommand(key: string, action?: string) {
    this.screen.key(key, action);
  }
  sendWheelCommand({ deltaY }: { deltaY: number }) {
    if (this.screen.app < 0) this.screen.page = deltaY > 0 ? 1 : 0;
    else this.screen.offset = Math.max(0, this.screen.offset + Math.sign(deltaY));
    this.repaint();
  }
  sendPasteCommand(value: string) {
    this.screen.clipboard = value;
    return true;
  }
  sendClipboardRequest() {
    this.events.onClipboard?.('text', this.screen.clipboard);
    return true;
  }
  sendHardwareKeyboardCommand(action: string) {
    if (action !== 'status') this.keyboard = action === 'connect';
    this.events.onHardwareKeyboardState?.({
      action,
      owner: 'preview',
      ok: true,
      supported: true,
      connected: this.keyboard,
    });
  }
  getPeerConnection() {
    return null;
  }
}
