import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { isAdmin } from "@/lib/auth";
export const runtime="nodejs";
export async function GET(request) {
 if (!await isAdmin(request)) return NextResponse.json({error:"Unauthorized"},{status:401});
 try { await connectDB(); const rows=await Series.find().sort({updatedAt:-1}).lean(); return NextResponse.json(rows); }
 catch(e){ return NextResponse.json({error:e.message},{status:500}); }
}
export async function POST(request) {
 if (!await isAdmin(request)) return NextResponse.json({error:"Unauthorized"},{status:401});
 try {
  await connectDB(); const body=await request.json(); delete body._id; delete body.__v;
  const doc=await Series.create(body); return NextResponse.json(doc,{status:201});
 } catch(e){ return NextResponse.json({error:e.code===11000?"That slug already exists":e.message},{status:400}); }
}
export async function PUT(request) {
 if (!await isAdmin(request)) return NextResponse.json({error:"Unauthorized"},{status:401});
 try {
  await connectDB(); const body=await request.json(); const {slug,...updates}=body;
  if(!slug) return NextResponse.json({error:"slug is required"},{status:400});
  delete updates._id; delete updates.__v;
  const doc=await Series.findOneAndUpdate({slug},updates,{new:true,runValidators:true});
  if(!doc) return NextResponse.json({error:"Series not found"},{status:404});
  return NextResponse.json(doc);
 } catch(e){ return NextResponse.json({error:e.message},{status:400}); }
}
export async function DELETE(request) {
 if (!await isAdmin(request)) return NextResponse.json({error:"Unauthorized"},{status:401});
 try { await connectDB(); const {slug}=await request.json(); await Series.deleteOne({slug}); return NextResponse.json({ok:true}); }
 catch(e){ return NextResponse.json({error:e.message},{status:400}); }
}
