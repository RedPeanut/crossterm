import os from 'os';
import { IPty, spawn } from 'node-pty';
import { EventEmitter } from 'events';
import DataBatcher from './DataBatcher';
import { TerminalBase, TerminalBaseOptions, withUtf8Locale } from './TerminalBase';
// import DataBatcher from 'main/terminal/DataBatcher'; // why not

interface TerminalLocalOptions extends TerminalBaseOptions {}

export class TerminalLocal extends TerminalBase {

  pty: IPty | null = null;
  batcher: DataBatcher | null = null;
  shell: string | undefined;
  initTimestamp: number = new Date().getTime();
  // options: TerminalLocalOptions;

  constructor(options: TerminalLocalOptions) {
    super(options);
    // this.options = options;
  }

  start() {
    const { uid } = this.options;
    // Initialize node-pty with an appropriate shell
    const shell = os.platform() === 'win32' ? 'cmd.exe' : 'bash';
    this.pty = spawn(shell!, [], {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: process.cwd(),
      env: withUtf8Locale(process.env)
    });

    this.batcher = new DataBatcher(uid);
    this.pty.onData((chunk) => {
      // console.log('chunk =', chunk);
      this.batcher?.write(chunk);
    });

    this.batcher.on('flush', (data: string) => {
      // console.log('flush event is called...');
      this.emit('data', data);
    });

    // 셸이 끝나면(exit 등) pty 는 죽은 상태라 resize/write 가 예외를 던진다.
    // 참조를 버리고 'close' 를 알려 main 의 터미널 목록에서 빠지게 한다.
    const pty = this.pty;
    pty.onExit(() => {
      if (this.pty !== pty) return; // destroy() 로 이미 정리됨
      this.pty = null;
      this.batcher?.flushPending();
      this.emit('close');
    });
    this.shell = shell;
  }

  async destroy(): Promise<void> {
    const pty = this.pty;
    this.pty = null;
    try {
      pty?.kill();
    } catch (e) {
      // 이미 종료된 pty
    }
  }

  write(data: string) {
    if (this.pty) {
      try {
        this.pty.write(data);
      } catch (e) {
        console.warn('[TerminalLocal] write failed:', (e as Error).message);
      }
    } else {
      console.warn('Warning: Attempted to write to a session with no pty');
    }
  }

  resize(cols: number, rows: number): void {
    if (!this.pty) return;
    try {
      this.pty.resize(cols, rows);
    } catch (e) {
      // onExit 이 오기 전 짧은 틈에 종료된 pty 를 resize 하면 예외가 난다.
      console.warn('[TerminalLocal] resize failed:', (e as Error).message);
    }
  }

}
