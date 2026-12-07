import { createServer, IncomingHttpHeaders, Server } from 'http';
import { AddressInfo } from 'net';

export interface ReceivedWebhook {
  headers: IncomingHttpHeaders;
  /** Raw body exactly as received; signatures are computed over these bytes. */
  rawBody: string;
  body: { id: string; event: string; createdAt: string; data: Record<string, unknown> };
}

/**
 * A subscriber endpoint for e2e suites. Records every request and answers
 * with the next scripted status (204 once the script is used up).
 */
export class WebhookReceiver {
  readonly received: ReceivedWebhook[] = [];
  private readonly script: number[] = [];
  private server?: Server;

  get url(): string {
    const { port } = this.server?.address() as AddressInfo;
    return `http://127.0.0.1:${port}/hooks`;
  }

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks).toString('utf8');
        this.received.push({ headers: req.headers, rawBody, body: JSON.parse(rawBody) });
        res.writeHead(this.script.shift() ?? 204);
        res.end();
      });
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
  }

  /** The next requests are answered with these statuses, in order. */
  answerNext(...statuses: number[]): void {
    this.script.push(...statuses);
  }

  ofEvent(event: string): ReceivedWebhook[] {
    return this.received.filter((hook) => hook.body.event === event);
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.server?.close(resolve));
  }
}
