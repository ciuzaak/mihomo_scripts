#!/bin/bash

while [[ "$#" -gt 0 ]]; do
    case $1 in
        -f|--flush) rm -rf ${MIHOMO_DIR}/rule_provider ${MIHOMO_DIR}/ASN.mmdb ${MIHOMO_DIR}/geoip.metadb ;;
        *) ;;
    esac
    shift
done

pkill mihomo
nohup ${MIHOMO_DIR}/mihomo -d ${MIHOMO_DIR} > ${MIHOMO_DIR}/runtime.log 2>&1 &
echo "Started mihomo"
