import mongoose from "mongoose";
const ServerSchema = new mongoose.Schema({ name: {type:String, required:true}, embedUrl:{type:String,required:true} }, {_id:false});
const EpisodeSchema = new mongoose.Schema({ number:{type:Number,required:true}, title:{type:String,default:""}, releasedAt:{type:String,default:""}, servers:{type:[ServerSchema],default:[]} }, {_id:false});
const SeriesSchema = new mongoose.Schema({
 slug:{type:String,required:true,unique:true,index:true}, title:{type:String,required:true},
 altTitle:String, cover:String, banner:String, status:{type:String,default:"Ongoing"},
 type:{type:String,default:"3D Original"}, releaseYear:Number, studio:String,
 genres:{type:[String],default:[]}, rating:String, featured:{type:Boolean,default:false},
 synopsis:String, episodes:{type:[EpisodeSchema],default:[]}
}, {timestamps:true});
export default mongoose.models.Series || mongoose.model("Series", SeriesSchema);
