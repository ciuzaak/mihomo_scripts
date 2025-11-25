wget ${MIHOMO_LINK} -O ${MIHOMO_DIR}/config.yaml
echo "Updated config.yaml"

pkill mihomo
nohup ${MIHOMO_DIR}/mihomo -d ${MIHOMO_DIR} > ${MIHOMO_DIR}/runtime.log 2>&1 &
echo "Started mihomo" 
