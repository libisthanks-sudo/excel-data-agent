import type { IncomingMessage, Server, ServerResponse } from 'node:http';

export const CONTENT_SECURITY_POLICY: string;
export const SECURITY_HEADERS: Record<string, string>;
export function createStaticHandler(distDir: string): (req: IncomingMessage, res: ServerResponse) => void;
export function createStaticServer(distDir: string): Server;
