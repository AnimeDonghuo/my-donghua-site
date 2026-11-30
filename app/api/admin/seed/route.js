import { NextResponse } from "next/server";
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
import { isAdmin } from "@/lib/auth";
import { SERIES_CATALOG } from "@/data/catalog";
export const runtime="nodejs";
export async function POST(request) {
 if(!await isAdmin(request)) return NextResponse.json({error:"Unauthorized"},{status:401});
 try {
  await connectDB();
  const count=await Series.countDocuments();
  if(count) return NextResponse.json({message:"Database already contains series; import skipped."});
  await Series.insertMany(SERIES_CATALOG);
  return NextResponse.json({ok:true,message:`Imported ${SERIES_CATALOG.length} sample series.`});
 } catch(e){
  console.error("Seed error:", e?.message || e);
  return NextResponse.json({error:"Seed failed. Check the server logs."},{status:500});
 }
}
