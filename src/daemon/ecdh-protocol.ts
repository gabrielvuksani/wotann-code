import { RPC_HKDF_KEY_BYTE_COUNT, RPC_HKDF_SALT } from "./rpc-protocol.js";

export const ECDH_HKDF_SALT = RPC_HKDF_SALT;
export const ECDH_HKDF_KEY_BYTE_COUNT = RPC_HKDF_KEY_BYTE_COUNT;

export function ecdhHkdfSaltBuffer(): Buffer {
  return Buffer.from(ECDH_HKDF_SALT, "utf8");
}
