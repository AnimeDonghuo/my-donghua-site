import { SignJWT, jwtVerify } from "jose";
const secret = () => {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");
  return new TextEncoder().encode(process.env.JWT_SECRET);
};
export async function createToken() {
  return new SignJWT({ role:"admin" }).setProtectedHeader({alg:"HS256"}).setIssuedAt().setExpirationTime("12h").sign(secret());
}
export async function isAdmin(request) {
  try {
    const token = request.cookies.get("admin_token")?.value;
    if (!token) return false;
    const {payload} = await jwtVerify(token, secret());
    return payload.role === "admin";
  } catch { return false; }
}
