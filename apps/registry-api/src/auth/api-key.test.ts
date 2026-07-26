import { describe, expect, test } from "vitest";
import { ApiKeyAuthenticator, AuthenticationError } from "./api-key.js";

function requestWithAuthorization(authorization: string | undefined) {
  return {
    headers: {
      authorization,
    },
  };
}

describe("ApiKeyAuthenticator", () => {
  test("returns configured auth context for the expected bearer token", async () => {
    const authenticator = new ApiKeyAuthenticator({
      apiKey: "local_registry_api_key",
      tenantId: "55555555-5555-4555-8555-555555555555",
      actorId: "66666666-6666-4666-8666-666666666666",
    });

    await expect(
      authenticator.authenticate(requestWithAuthorization("Bearer local_registry_api_key") as never)
    ).resolves.toStrictEqual({
      tenantId: "55555555-5555-4555-8555-555555555555",
      actorId: "66666666-6666-4666-8666-666666666666",
    });
  });

  test("rejects missing or wrong credentials", async () => {
    const authenticator = new ApiKeyAuthenticator({
      apiKey: "local_registry_api_key",
      tenantId: "55555555-5555-4555-8555-555555555555",
      actorId: "66666666-6666-4666-8666-666666666666",
    });

    await expect(authenticator.authenticate(requestWithAuthorization(undefined) as never)).rejects.toBeInstanceOf(
      AuthenticationError
    );
    await expect(
      authenticator.authenticate(requestWithAuthorization("Bearer wrong") as never)
    ).rejects.toBeInstanceOf(AuthenticationError);
  });
});
