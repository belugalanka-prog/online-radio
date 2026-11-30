export type Device = {
  name: string;
  branch: string;
  business: string;
  status: "Online" | "Offline";
  track: string;
  since: string;
  initials: string;
  color: string;
};

export const devices: Device[] = [
  { name: "Colombo 01 · Player", branch: "Colombo 01", business: "Cinnamon & Co.", status: "Online", track: "Golden Hour · JVKE", since: "Playing for 2h 14m", initials: "C", color: "lavender" },
  { name: "Galle Fort · Player", branch: "Galle Fort", business: "Cinnamon & Co.", status: "Online", track: "Put Your Records On · Corinne Bailey Rae", since: "Playing for 48m", initials: "G", color: "mint" },
  { name: "Kandy City · Player", branch: "Kandy City", business: "Good Morning Café", status: "Online", track: "Sunset Lover · Petit Biscuit", since: "Playing for 1h 06m", initials: "K", color: "peach" },
  { name: "Matara · Player", branch: "Matara", business: "Serendib Living", status: "Offline", track: "Last seen 10:42 AM", since: "Offline · 16 min", initials: "M", color: "blue" },
];

export const businesses = [
  { name: "Cinnamon & Co.", initials: "CC", category: "Cafés & dining", branches: 5, devices: 4, plan: "Business Plus", status: "Active", color: "lavender" },
  { name: "Good Morning Café", initials: "GM", category: "Cafés & dining", branches: 3, devices: 3, plan: "Small Business", status: "Active", color: "peach" },
  { name: "Serendib Living", initials: "SL", category: "Home & lifestyle", branches: 5, devices: 4, plan: "Business Plus", status: "Payment due", color: "mint" },
  { name: "The Sunday Edit", initials: "SE", category: "Fashion & apparel", branches: 2, devices: 2, plan: "Small Business", status: "Active", color: "blue" },
  { name: "Bloom Pharmacy", initials: "BP", category: "Pharmacy", branches: 6, devices: 6, plan: "Enterprise", status: "Active", color: "rose" },
];

export const campaigns = [
  { name: "Afternoon refresh", advertiser: "Cinnamon & Co.", schedule: "Every 6 songs · 9:00 AM–7:00 PM", plays: "1,284", progress: 72, status: "Live", color: "lavender" },
  { name: "Summer collection", advertiser: "The Sunday Edit", schedule: "Every 45 min · Weekdays", plays: "846", progress: 48, status: "Live", color: "peach" },
  { name: "Fresh picks, every day", advertiser: "Good Morning Café", schedule: "12:00 PM · Daily", plays: "312", progress: 31, status: "Scheduled", color: "mint" },
];

export const tracks = [
  { title: "Golden Hour", artist: "JVKE", category: "English · Pop", duration: "3:29", plays: "2,418", status: "Available" },
  { title: "Manike Mage Hithe", artist: "Yohani", category: "Sinhala · Pop", duration: "3:15", plays: "2,106", status: "Available" },
  { title: "Put Your Records On", artist: "Corinne Bailey Rae", category: "English · Soul", duration: "3:35", plays: "1,841", status: "Available" },
  { title: "Munbe Vaa", artist: "Shreya Ghoshal", category: "Tamil · Melody", duration: "5:58", plays: "1,326", status: "Available" },
  { title: "Sunset Lover", artist: "Petit Biscuit", category: "Instrumental", duration: "3:57", plays: "1,209", status: "Available" },
];

export const navGroups = [
  { title: "WORKSPACE", items: ["Overview", "Businesses", "Branches", "Devices"] },
  { title: "AUDIO", items: ["Music library", "Categories", "Playlists", "Ad campaigns", "Hourly announcements", "Scheduled announcements", "Seasonal campaigns"] },
  { title: "BUSINESS", items: ["Subscription plans", "Subscriptions", "Payments", "Activation codes"] },
  { title: "INSIGHTS", items: ["Analytics", "Reports"] },
];
