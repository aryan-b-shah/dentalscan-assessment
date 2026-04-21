import { NextResponse } from "next/server";
import prisma from "@/lib/prisma";

/**
 * CHALLENGE: MESSAGING SYSTEM
 * 
 * Your goal is to build a basic communication channel between the Patient and Dentist.
 * 1. Implement the POST handler to save a new message into a Thread.
 * 2. Implement the GET handler to retrieve message history for a given thread.
 * 3. Focus on data integrity and proper relations.
 */

export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const threadId = searchParams.get("threadId");

    if (!threadId) {
      return NextResponse.json({ error: "Missing threadId" }, { status: 400 });
    }

    const thread = await prisma.thread.findUnique({
      where: { id: threadId },
      include: {
        messages: {
          orderBy: { createdAt: "asc" },
        },
      },
    });

    return NextResponse.json({ messages: thread?.messages ?? [] });
  } catch (err) {
    console.error("Messaging GET API Error:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: Request) {
  try {
    const body = await req.json();
    const { threadId, content, sender } = body;

    if (!threadId || typeof threadId !== "string") {
      return NextResponse.json({ error: "threadId is required" }, { status: 400 });
    }
    if (!content || typeof content !== "string" || !content.trim()) {
      return NextResponse.json({ error: "content is required" }, { status: 400 });
    }
    if (sender !== "patient" && sender !== "dentist") {
      return NextResponse.json({ error: "sender must be patient or dentist" }, { status: 400 });
    }

    await prisma.thread.upsert({
      where: { id: threadId },
      update: {},
      create: {
        id: threadId,
        patientId: "demo-patient-1",
      },
    });

    const message = await prisma.message.create({
      data: {
        threadId,
        content: content.trim(),
        sender,
      },
    });

    return NextResponse.json({ ok: true, message });
  } catch (err) {
    console.error("Messaging API Error:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
