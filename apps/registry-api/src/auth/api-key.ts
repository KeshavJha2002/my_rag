import type { FastifyRequest } from "fastify";

export type AuthContext = {
  tenantId: string;
  actorId: string;
};

export type Authenticator = {
  authenticate(request: FastifyRequest): Promise<AuthContext>;
};

export class AuthenticationError extends Error {
  constructor() {
    super("Authentication failed");
  }
}

export type ApiKeyAuthenticatorOptions = {
  apiKey: string;
  tenantId: string;
  actorId: string;
};

export class ApiKeyAuthenticator implements Authenticator {
  private readonly apiKey: string;
  private readonly tenantId: string;
  private readonly actorId: string;

  constructor(options: ApiKeyAuthenticatorOptions) {
    this.apiKey = options.apiKey;
    this.tenantId = options.tenantId;
    this.actorId = options.actorId;
  }

  async authenticate(request: FastifyRequest): Promise<AuthContext> {
    const authorization = request.headers.authorization;

    if (authorization !== `Bearer ${this.apiKey}`) {
      throw new AuthenticationError();
    }

    return {
      tenantId: this.tenantId,
      actorId: this.actorId,
    };
  }
}
