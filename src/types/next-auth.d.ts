import "next-auth";

declare module "next-auth" {
  interface Session {
    /** This device's `user_sessions` row (D-041). */
    sid?: string;
    user: {
      id: string;
      name?: string | null;
      email?: string | null;
      image?: string | null;
    };
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    /** GitHub variant: the numeric id, rechecked against `OWNER_ALLOWLIST` on every session read. */
    githubId?: string;
    /** Azure variant: the Entra object id (`oid` claim), rechecked the same way. */
    entraOid?: string;
  }
}
