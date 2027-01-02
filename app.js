"use strict";

// 화면 코드는 js/ 폴더에 기능별로 있다. index.html에 적힌 순서대로 읽고, 마지막에 여기서 시작한다.
// 업데이트 확인이 index.html의 app.js?v= 값을 보므로 이 파일 이름은 그대로 둔다.

// 파일을 하나라도 못 받았으면 반쯤 켜진 화면 대신, 한 번 새로 불러 보고 그래도 안 되면 알려 준다.
// 예전 index.html이 기기에 남아 js/ 파일을 아예 읽지 않은 경우도 여기서 걸린다.
if (window.appScriptsFailed || typeof boot !== "function") {
  const key = "ai-office-reloaded-at";
  if (Date.now() - Number(sessionStorage.getItem(key) || 0) > 60 * 1000) {
    sessionStorage.setItem(key, String(Date.now()));
    location.reload();
  } else {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.textContent = "다시 불러오기";
    retry.addEventListener("click", () => location.reload());
    document.querySelector("#login-error").replaceChildren("화면을 다 불러오지 못했어요. 인터넷 연결을 확인해 주세요. ", retry);
  }
} else {
  boot();
}
