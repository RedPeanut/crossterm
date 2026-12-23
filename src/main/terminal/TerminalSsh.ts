import { AuthenticationType, Client, ClientChannel, ClientErrorExtensions, AnyAuthMethod, KeyboardInteractiveCallback, NegotiatedAlgorithms, Prompt } from 'ssh2';
import { EventEmitter } from 'events';
import { Socket, connect as netConnect } from 'net';
import DataBatcher from './DataBatcher';
import { resolveUtf8Lang, TerminalBase, TerminalBaseOptions } from './TerminalBase';
// import { TerminalOptions } from 'main/Types';

interface TerminalSshOptions extends TerminalBaseOptions {}

/** 비밀번호 입력 시 글자 대신 보여줄 문자. */
const PASSWORD_MASK = '●';

/**
 * TCP 연결을 기다리는 최대 시간(ms). 방화벽이 패킷을 버리면 응답이 없으므로
 * ssh2의 readyTimeout(연결 + 핸드셰이크, 기본 20초)까지 기다리지 않고 먼저 실패시킨다.
 */
const CONNECT_TIMEOUT = 5000;

/** 비밀번호를 다시 물어볼 최대 횟수(OpenSSH 기본값과 같다). */
const MAX_PASSWORD_PROMPTS = 3;

/**
 * authHandler의 next. ssh2는 false를 받으면 인증을 포기하지만(lib/client.js),
 * @types/ssh2의 NextAuthHandler에는 false가 빠져 있어 따로 정의한다.
 */
type AuthNext = (auth: AnyAuthMethod | false) => void;

/**
 * 터미널에서 두 칸을 차지하는 문자인지 판단한다(한글, 한자, 전각 문자 등).
 * 렌더러의 xterm은 unicode11 애드온 없이 기본(Unicode 6) 폭 규칙을 쓰므로,
 * 같은 기준인 Markus Kuhn의 wcwidth 표를 따른다.
 */
function isWideChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return cp >= 0x1100 && (
    cp <= 0x115f ||                                   // 한글 자모(초성)
    cp === 0x2329 || cp === 0x232a ||
    (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) || // CJK, 호환 자모 ~ 이(Yi)
    (cp >= 0xac00 && cp <= 0xd7a3) ||                 // 한글 음절
    (cp >= 0xf900 && cp <= 0xfaff) ||                 // CJK 호환 한자
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||                 // 전각 문자
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x30000 && cp <= 0x3fffd)
  );
}

/** 입력한 글자를 화면에서 지우는 시퀀스. 두 칸짜리 문자면 두 칸을 지운다. */
function eraseSequence(shown: string): string {
  return isWideChar(shown) ? '\b\b  \b\b' : '\b \b';
}

/** 연결 전 터미널에서 한 줄을 입력받는 중인 상태. */
interface LinePrompt {
  echo: boolean;
  buffer: string;
  resolve: (line: string | undefined) => void;
}

export class TerminalSsh extends TerminalBase {

  // options: TerminalSshOptions;
  batcher: DataBatcher | null = null;
  conn?: Client;
  /** TCP 연결 중인 소켓. 연결되면 ssh2에 넘긴다. */
  socket?: Socket;
  stream?: ClientChannel;
  /** 마지막으로 받은 터미널 크기. 셸이 열리기 전에 온 resize 를 셸을 열 때 적용한다. */
  size?: { cols: number, rows: number };
  /** 사용자 이름/비밀번호를 입력받는 중이면 설정된다. 이때 입력은 SSH가 아니라 여기로 간다. */
  linePrompt?: LinePrompt;
  username = '';
  storedPasswordUsed = false;
  passwordPrompts = 0;

  constructor(options: TerminalSshOptions) {
    super(options);
    // this.options = options;
    // this.start(options);
  }

  start() {
    // console.log('start() is called..');
    // const { uid } = this.options;
    this.batcher = new DataBatcher(this.options.uid);
    this.batcher.on('flush', (data: string) => {
      // console.log('flush event is called...');
      this.emit('data', data);
    });

    const conn = this.conn = new Client();
    let connected = false;
    /* conn.on('keyboard-interactive',
      (
        name,
        instructions,
        instructionsLang,
        prompts,
        finish
      ) => {

      }
    ); */
    conn.on('handshake', async (data: NegotiatedAlgorithms) => {
      console.log('data =', data);
    });
    conn.on('x11', () => {});
    conn.on('ready', () => {
      // console.log('ready event is called..');
      connected = true;
      this.emit('connected');

      // open shell channel
      // ssh 클라이언트(SendEnv LANG)처럼 LANG을 보낸다. 서버가 AcceptEnv로 허용하지 않으면 무시된다.
      conn.shell(
        { term: 'xterm-256color', ...this.size },
        { env: { LANG: resolveUtf8Lang() } },
        (err, stream) => {
          if (err) throw err;
          stream.on('close', () => {
            console.log('Stream :: close');
            conn.end();
          }).on('data', (data: any) => {
            //console.log('OUTPUT: ' + data);
            this.batcher?.write(data);
          });
          this.stream = stream;
        }
      );
    });
    // exit 등으로 서버가 끊거나 conn.end()로 끊으면 알린다.
    // 연결 전에 실패한 경우는 'error'로 이미 알렸으므로 'Connection Closed'를 또 보내지 않는다.
    conn.once('close', () => {
      if (connected) {
        // 남은 출력을 먼저 보내야 'Connection Closed.' 가 그 뒤에 찍힌다.
        this.batcher?.flushPending();
        this.emit('close');
      }
    });
    conn.on('error', (error: Error & ClientErrorExtensions) => {
      /* console.log('error =', error);
      if (error.message.includes('All configured authentication methods failed')) {
        console.log('TODO: show popup in render');
      } */
     this.emit('error', error);
    });

    /* // console.log('this.options =', this.options);
    if (this.options.url) {
      conn.connect({
        host: this.options.url.host,
        port: this.options.url.port,
        username: this.options.url.username,
        password: this.options.url.password,
        // privateKey: options.url.password,
        // hostVerifier: (key: any) => { return true; },
        // authHandler: (methodsLeft, partialSuccess, callback) => {}
      });
    }; */
    void this.connect(conn);
  }

  /**
   * 사용자 이름이 비어 있으면 터미널에서 먼저 묻고 접속한다.
   * 비밀번호는 authHandler에서 서버가 요구할 때 묻는다.
   */
  async connect(conn: Client): Promise<void> {
    const url = this.options.url;
    if (!url) {
      return;
    }

    let username = url.username?.trim() ?? '';
    if (!username) {
      const line = await this.readLine('login as: ', true);
      if (this.conn !== conn) {
        return; // 입력받는 사이 탭이 닫혔다.
      }
      if (line === undefined || !line.trim()) {
        this.emit('error', new Error('Login cancelled'));
        return;
      }
      username = line.trim();
    }
    this.username = username;

    let sock: Socket;
    try {
      sock = await this.openSocket(url.host, url.port);
    } catch (error) {
      if (this.conn === conn) {
        this.emit('error', error);
      }
      return;
    }
    if (this.conn !== conn) {
      sock.destroy();
      return; // 연결하는 사이 탭이 닫혔다.
    }

    conn.connect({
      sock,
      username,
      tryKeyboard: true,
      authHandler: (authsLeft, partialSuccess, next) => void this.nextAuth(authsLeft, next as AuthNext),
    });
  }

  /**
   * 다음 인증 방법을 고른다. 저장된 비밀번호가 있으면 먼저 쓰고,
   * 없거나 거부되면 터미널에서 비밀번호를 묻는다.
   */
  async nextAuth(authsLeft: AuthenticationType[] | null, next: AuthNext): Promise<void> {
    const username = this.username;
    if (!authsLeft) {
      // 첫 시도: 서버가 허용하는 인증 방법 목록을 받기 위해 'none'으로 시작한다.
      next({ type: 'none', username });
      return;
    }

    if (authsLeft.includes('password')) {
      const stored = this.options.url?.password;
      if (stored && !this.storedPasswordUsed) {
        this.storedPasswordUsed = true;
        next({ type: 'password', username, password: stored });
        return;
      }
      if (this.passwordPrompts < MAX_PASSWORD_PROMPTS) {
        if (this.passwordPrompts > 0 || this.storedPasswordUsed) {
          this.writeLocal('Permission denied, please try again.\r\n');
        }
        this.passwordPrompts++;
        const password = await this.readLine(`${username}@${this.options.url?.host}'s password: `, false);
        next(password === undefined ? false : { type: 'password', username, password });
        return;
      }
    } else if (authsLeft.includes('keyboard-interactive') && this.passwordPrompts < MAX_PASSWORD_PROMPTS) {
      this.passwordPrompts++;
      next({
        type: 'keyboard-interactive',
        username,
        prompt: (name, instructions, lang, prompts, finish) => void this.answerPrompts(name, instructions, prompts, finish),
      });
      return;
    }

    /* // 서버는 계정이 없는지 비밀번호가 틀렸는지 알려주지 않으므로(사용자 열거 방지),
    // OpenSSH처럼 서버가 허용하는 인증 방식만 보여준다.
    this.writeLocal(`Permission denied (${authsLeft.join(',')}).\r\n`);
    if (this.passwordPrompts > 0 || this.storedPasswordUsed) {
      this.writeLocal('Check the username and password.\r\n');
    } */
    next(false);
  }

  /**
   * host:port 로 TCP 연결한다. CONNECT_TIMEOUT 안에 연결되지 않으면 실패한다.
   * 연결 거부(ECONNREFUSED)처럼 바로 오는 오류는 그대로 돌려준다.
   */
  openSocket(host: string, port: number): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const sock = this.socket = netConnect({ host, port });
      const timer = setTimeout(() => {
        settle();
        sock.destroy();
        reject(new Error(`Connection timed out: no response from ${host}:${port} within ${CONNECT_TIMEOUT / 1000} seconds`));
      }, CONNECT_TIMEOUT);
      const settle = () => {
        clearTimeout(timer);
        sock.removeListener('connect', onConnect);
        sock.removeListener('error', onError);
        sock.removeListener('close', onClose);
        if (this.socket === sock) {
          this.socket = undefined;
        }
      };
      const onConnect = () => {
        settle();
        resolve(sock);
      };
      const onError = (error: Error) => {
        settle();
        reject(error);
      };
      // 탭을 닫아 destroy()가 소켓을 없애면 'error' 없이 닫히므로 여기서 끝낸다.
      const onClose = () => onError(new Error('Connection cancelled'));
      sock.once('connect', onConnect);
      sock.once('error', onError);
      sock.once('close', onClose);
    });
  }

  /** keyboard-interactive 인증에서 서버가 보낸 질문들을 차례로 묻는다. */
  async answerPrompts(name: string, instructions: string, prompts: Prompt[], finish: KeyboardInteractiveCallback): Promise<void> {
    for (const text of [name, instructions]) {
      if (text) {
        this.writeLocal(`${text}\r\n`);
      }
    }
    const answers: string[] = [];
    for (const prompt of prompts) {
      const answer = await this.readLine(prompt.prompt, prompt.echo ?? false);
      if (answer === undefined) {
        this.conn?.end();
        return;
      }
      answers.push(answer);
    }
    finish(answers);
  }

  /** 연결 전 안내 문구를 터미널에 출력한다. */
  writeLocal(text: string): void {
    this.batcher?.write(text);
  }

  /**
   * 터미널에서 한 줄을 입력받는다. Enter로 끝나고, Ctrl+C면 undefined를 돌려준다.
   * echo가 false면 입력한 글자 대신 ●를 보여준다(비밀번호).
   */
  readLine(prompt: string, echo: boolean): Promise<string | undefined> {
    this.linePrompt?.resolve(undefined);
    this.writeLocal(prompt);
    return new Promise(resolve => {
      this.linePrompt = { echo, buffer: '', resolve };
    });
  }

  /** readLine 중에 들어온 키 입력을 처리한다. */
  handlePromptInput(prompt: LinePrompt, data: string): void {
    // 화살표 등 이스케이프 시퀀스는 무시한다.
    const text = data.replace(/\x1b\[[0-9;?]*[A-Za-z~]|\x1bO[A-Za-z]/g, '');
    for (const ch of text) {
      if (ch === '\r' || ch === '\n') {
        this.writeLocal('\r\n');
        this.finishPrompt(prompt.buffer);
        return;
      } else if (ch === '\x03') { // Ctrl+C
        this.writeLocal('^C\r\n');
        this.finishPrompt(undefined);
        return;
      } else if (ch === '\x7f' || ch === '\b') {
        const chars = [...prompt.buffer];
        const last = chars.pop();
        if (last !== undefined) {
          prompt.buffer = chars.join('');
          this.writeLocal(eraseSequence(prompt.echo ? last : PASSWORD_MASK));
        }
      } else if (ch === '\x15') { // Ctrl+U: 줄 지우기
        this.writeLocal([...prompt.buffer].map(c => eraseSequence(prompt.echo ? c : PASSWORD_MASK)).join(''));
        prompt.buffer = '';
      } else if (ch >= ' ') {
        prompt.buffer += ch;
        this.writeLocal(prompt.echo ? ch : PASSWORD_MASK);
      }
    }
  }

  finishPrompt(line: string | undefined): void {
    const prompt = this.linePrompt;
    this.linePrompt = undefined;
    prompt?.resolve(line);
  }

  async destroy(): Promise<void> {
    this.finishPrompt(undefined);
    this.socket?.destroy();
    this.socket = undefined;
    this.stream?.end();
    delete this.stream;
    this.conn?.end();
    delete this.conn;
  }

  /* on(event: any, cb: any) {
    this.stream?.on(event, cb);
    this.stream?.stderr.on(event, cb);
  } */

  write(data: string) {
    if (this.linePrompt) {
      this.handlePromptInput(this.linePrompt, data);
      return;
    }
    try {
      this.stream?.write(data);
      // this.writeLog(data);
    } catch (e) {
      // log.error(e);
    }
  } //*/

  resize(cols: number, rows: number): void {
    this.size = { cols, rows };
    try {
      this.stream?.setWindow(rows, cols, 0, 0);
    } catch (e) {
      // stream may not be ready yet
    }
  }
}
