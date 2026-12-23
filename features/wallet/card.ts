import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

/* A gift's Christmas card is a picture uploaded to Blossom encrypted with a key of its own,
   derived from the gift's seed (the same seed the link already carries). The link names the
   ciphertext's hash and the servers that have it; anyone who opens the link has the seed, so
   anyone can open the card, and a Blossom server only ever sees ciphertext. */

const CARD_SALT = "routstr-gift-card-v1";

/** The 32-byte key a gift's card is encrypted with, derived from the gift seed. */
export const cardKey = (seed: Uint8Array): Uint8Array =>
  hkdf(sha256, seed, new TextEncoder().encode(CARD_SALT), undefined, 32);
