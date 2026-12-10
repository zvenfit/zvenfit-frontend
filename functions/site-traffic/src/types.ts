export type Headers = Record<string, string>;

export interface HttpEvent {
  body?: string | null;
  headers?: Record<string, string | undefined>;
  httpMethod?: string;
  isBase64Encoded?: boolean;
  requestContext?: {
    identity?: {
      sourceIp?: string;
    };
  };
}

export interface HttpResponse {
  statusCode: number;
  headers: Headers;
  body: string;
}
