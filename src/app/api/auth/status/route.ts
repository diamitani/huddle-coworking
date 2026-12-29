import { NextResponse } from "next/server"
import { isAuthConfigured } from "@/lib/auth-cognito"

export async function GET() {
  return NextResponse.json({ configured: isAuthConfigured() })
}
