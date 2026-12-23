export function periodDates(period,anchor,from,to){
 const valid=s=>typeof s==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s)&&s.slice(0,4)>='1000'&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;
 if(period==='custom')return valid(from)&&valid(to)&&from<=to?{from,to}:null;
 if(!valid(anchor)||!['day','week','month','year'].includes(period))return null;
 const d=new Date(anchor+'T00:00:00Z'),year=d.getUTCFullYear(),month=d.getUTCMonth(),day=x=>x.toISOString().slice(0,10);
 if(period==='day')return {from:anchor,to:anchor};
 if(period==='week'){d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));from=day(d);d.setUTCDate(d.getUTCDate()+6);return {from,to:day(d)};}
 if(period==='month')return {from:day(new Date(Date.UTC(year,month,1))),to:day(new Date(Date.UTC(year,month+1,0)))};
 return {from:year+'-01-01',to:year+'-12-31'};
}
