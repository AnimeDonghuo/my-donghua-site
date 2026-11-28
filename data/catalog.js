export const SERIES_CATALOG = [
  { slug:"chronicles-of-jade-peak", title:"Chronicles of Jade Peak", altTitle:"Yu Feng Ji", cover:"https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=600&q=80", banner:"https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=1400&q=80", status:"Ongoing", type:"3D Original", releaseYear:2026, studio:"Your Studio Name", genres:["Action","Cultivation","Fantasy"], rating:"9.4", featured:true, synopsis:"An original 3D animated journey following a young disciple ascending the nine trials of Jade Peak to restore a shattered spiritual meridian.", episodes:[{number:1,title:"Awakening at the Summit",releasedAt:"2 days ago",servers:[{name:"Server 1 (YouTube)",embedUrl:"https://www.youtube.com/embed/dQw4w9WgXcQ"},{name:"Server 2 (Vimeo)",embedUrl:"https://player.vimeo.com/video/76979871"}]},{number:2,title:"Trial of the Azure Flame",releasedAt:"1 hour ago",servers:[{name:"Server 1 (YouTube)",embedUrl:"https://www.youtube.com/embed/dQw4w9WgXcQ"},{name:"Server 2 (Dailymotion)",embedUrl:"https://www.dailymotion.com/embed/video/x84sh87"}]}]},
  { slug:"cyber-lantern-2099", title:"Cyber Lantern 2099", altTitle:"Neon Realm", cover:"https://images.unsplash.com/photo-1542751371-adc38448a05e?w=600&q=80", banner:"https://images.unsplash.com/photo-1515630278258-407f66498911?w=1400&q=80", status:"Completed", type:"2D Original", releaseYear:2025, studio:"Your Studio Name", genres:["Sci-Fi","Action","Mystery"], rating:"8.9", featured:false, synopsis:"In a rain-drenched neo-metropolis, an independent courier uncovers an encrypted memory core tied to the city's vanished founder.", episodes:[{number:1,title:"Rain Over Sector 9",releasedAt:"1 week ago",servers:[{name:"Server 1 (YouTube)",embedUrl:"https://www.youtube.com/embed/dQw4w9WgXcQ"}]}]}
];
import { connectDB } from "@/lib/db";
import Series from "@/models/Series";
export async function getSeriesCatalog() {
 try { await connectDB(); const docs=await Series.find().lean(); if(docs.length) return docs.map(({_id,...x})=>x); }
 catch(e) { console.error("MongoDB catalog read failed:",e.message); }
 return SERIES_CATALOG;
}
export async function getSeriesBySlug(slug) {
 const all=await getSeriesCatalog(); return all.find(s=>s.slug===slug)||null;
}
export async function getLatestEpisodes() {
 const all=await getSeriesCatalog(); const list=[];
 all.forEach(series=>series.episodes.forEach(ep=>list.push({seriesSlug:series.slug,seriesTitle:series.title,cover:series.cover,type:series.type,status:series.status,...ep})));
 return list.reverse();
}
