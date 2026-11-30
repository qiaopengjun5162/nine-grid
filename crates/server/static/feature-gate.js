// 链上页面的「上线闸门」：和 features.js 读同一份 features.json。
//
// 区别是这一层管「能不能进」，不是「看不看得见入口」：
// 即使有人直接把 /chain.html 贴进地址栏，未上线时也不加载链上 bundle、
// 不碰钱包，直接送到统一的说明页。
//
// 路径从 import.meta.url 推导，Pages 的 /nine-grid/ 子路径同样成立。

export async function web3Gate(from) {
  var on = false;
  try {
    var resp = await fetch(new URL("./features.json", import.meta.url), { cache: "no-cache" });
    if (resp.ok) {
      var flags = await resp.json();
      on = !!(flags && flags.web3 && flags.web3.enabled === true);
    }
  } catch (e) {
    // 清单丢失 = 未上线。保持关闭，不让半成品页面露出来。
  }

  if (!on) {
    var target = new URL("./feature-off.html", import.meta.url);
    target.searchParams.set("feature", "web3");
    target.searchParams.set("from", from || "");
    location.replace(target.toString());
  }
  return on;
}
